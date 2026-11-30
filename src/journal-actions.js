import fs from "fs";
import path from "path";
import { archiveCompletedTo } from "./journal-archive.js";
import { planJournal, renderJournal, ACTIVE_HEADING, LEGACY_HEADINGS, hasBoundedJournalFrame, orderMorningSleep } from "./organize-journal.js";
import { readJournalLayout, configuredJournalLayout, repairJournalLayout, stripJournalLayout, JOURNAL_LAYOUT_INCOMPLETE, isJournalLayoutIncompleteError } from "./journal-layout.js";
import { normalizeJournalPolicy, DEFAULT_JOURNAL_POLICY } from "./journal-policy.js";
import { openSharedJournalSetupModal } from "./journal-setup-modal.js";
import { activeJob } from "./workflow.js";
import { dayKeyToday, journalPath, resolveRecordRules } from "./constants.js";
import { isDesktopHost, vaultConfigDir } from "./host-bridge.js";
import { normalizeProjectRoot } from "./readers.js";
import { ArchiveTargetModal, askJournalMarkerRepair } from "./dialog.js";
import * as J from "./journal.js";
import { mentionTrigger } from "./task-mentions.js";
import { t } from "./i18n.js";
import {
  openBatchStatusMenu, itemLineFor, parentItem, contentSpan, selectionLineRanges, groupRowsEdit,
} from "./task-status.js";
import { ProjectWorkbenchModal } from "./workbench-modal.js";
import { extractTaskBoardGroups, resolveSessionProject, STANDALONE_PROJECT_ID } from "./project-workbench.js";
import { setTaskBoardEffect, taskBoardMode } from "./fractal-board.js";

const fsp = fs.promises;

// Which journal the two commands act on: the note you are looking at when it
// sits next to today's journal, otherwise today's journal.
export function journalTarget(plugin) {
  const current = plugin.app.workspace.getActiveFile(), today = plugin.journalSync.todayJournal();
  return current?.parent?.path === today?.parent?.path ? current : today;
}

export async function journalPlan(plugin, file, base) {
  const tracked = new Map();
  const add = (id, sid) => { if (!id) return; if (!tracked.has(id)) tracked.set(id, new Set()); if (sid) tracked.get(id).add(sid); };
  for (const day of Object.values(plugin.settings.autoLogState || {})) for (const [sid, rec] of Object.entries(day)) if (!rec.skip && !rec.gone) add(rec.blockId, sid);
  for (const [sid, rec] of Object.entries(plugin.settings.taskBindings || {})) add(rec.blockId, sid);
  for (const job of Object.values(plugin.jobs)) if (job.path === file.path) add(job.blockId, job.sessionId);
  const turns = new Map(Object.entries(plugin.settings.archiveTaskTurns || {}));
  for (const [sid, meta] of plugin.usage.meta) turns.set(sid, Math.max(meta.turns || 0, meta.rounds?.length || 0));
  for (const job of Object.values(plugin.jobs)) if (job.sessionId) turns.set(job.sessionId, Math.max(turns.get(job.sessionId) || 0, job.conversation?.filter(m => m.role === "user").length || 0));
  return planJournal(base, {
    tracked,
    archived: plugin.autoLog.archived(),
    turns,
    layout: configuredJournalLayout(plugin.settings),
    showTimeRange: resolveRecordRules(plugin.settings).showTimeRange,
    placementPolicy: plugin.getJournalPolicy(),
  });
}

export async function writeJournal(plugin, file, base, next) {
  const view = plugin.viewForPath(file.path);
  if (view?.editor?.cm) {
    if (view.editor.getValue() !== base || view.editor.cm.composing) return false;
    const change = J.diffLines(base, next);
    view.editor.cm.dispatch({ changes: { from: view.editor.posToOffset(change.from), to: view.editor.posToOffset(change.to), insert: change.text }, userEvent: "agent-deck.organize" });
    return true;
  }
  return plugin.autoLog.write(file, base, next, { cleanup: false });
}

// 确定性无损自愈：先最小补齐标记；补不齐但可见 ## 标题与 --- 框架完整时，剥掉残余坏标记交给标题边界接管。
export function autoHealJournalMarkers(plugin, base) {
  const layout = configuredJournalLayout(plugin.settings);
  const fixed = repairJournalLayout(base, layout);
  if (fixed) return fixed;
  const stripped = stripJournalLayout(base);
  if (stripped !== base && hasBoundedJournalFrame(stripped, layout)) return stripped;
  return null;
}

// Rebuild only the bounded task sections; outside notes remain untouched.
export async function organizeJournal(plugin, file = plugin.journalTarget()) {
  if (!file) return plugin.notice(t("请先打开日记"));
  await plugin.usage?.readCodexTitles?.({ force: true });
  await plugin.usage?.readCodexArchived?.({ force: true });
  const base = await plugin.readNote(file.path);
  let plan;
  try {
    plan = await plugin.journalPlan(file, base);
  } catch (e) {
    if (!isJournalLayoutIncompleteError(e)) throw e;
    const healed = plugin.autoHealJournalMarkers(base);
    if (healed) {
      plan = await plugin.journalPlan(file, healed);
    } else {
      return plugin.repairJournalMarkers(file, base);
    }
  }
  const next = orderMorningSleep(plugin, renderJournal(plan));
  if (next !== base && !await plugin.writeJournal(file, base, next)) return plugin.notice(t("日记刚有变化，请再整理一次"));
  let stateChanged = false;
  const today = dayKeyToday(plugin.settings);
  for (const entry of plan.done || []) {
    if (!entry.archivedDone) continue;
    const sids = new Set(Array.isArray(entry.sid) ? entry.sid : []);
    const marked = new Set();
    for (const daySt of Object.values(plugin.settings.autoLogState || {})) {
      for (const [sid, rec] of Object.entries(daySt || {})) {
        if (!rec || rec.gone) continue;
        if (!sids.has(sid) && !(entry.blockId && rec.blockId === entry.blockId)) continue;
        const meta = plugin.usage?.meta?.get?.(sid);
        rec.status = "done";
        rec.archivedDone = true;
        if (rec.doneEndMs == null) rec.doneEndMs = meta?.lastAt || Date.now();
        if (rec.doneRounds == null) rec.doneRounds = Array.isArray(meta?.rounds) ? meta.rounds.length : 0;
        marked.add(sid);
        stateChanged = true;
      }
    }
    for (const sid of sids) {
      if (marked.has(sid)) continue;
      const meta = plugin.usage?.meta?.get?.(sid);
      const st = ((plugin.settings.autoLogState ||= {})[today] ||= {});
      st[sid] = {
        ...(st[sid] || {}),
        skip: true,
        bound: true,
        ...(entry.blockId ? { blockId: entry.blockId } : {}),
        status: "done",
        archivedDone: true,
        doneEndMs: meta?.lastAt || Date.now(),
        doneRounds: Array.isArray(meta?.rounds) ? meta.rounds.length : 0,
      };
      stateChanged = true;
    }
  }
  if (stateChanged) await plugin.saveSettings();
  plugin.refreshUI();
  plugin.notice(plan.count.total ? t("已整理 {count} 个任务", { count: plan.count.total }) : t("已建立日志分区，区外笔记保持原样"));
}

// 分区标记被删掉且无法无损自愈时先问一句：点头才重建，不点头一个字都不动。
export async function repairJournalMarkers(plugin, file, base, { retry } = {}) {
  const fixed = repairJournalLayout(base, configuredJournalLayout(plugin.settings));
  const mode = fixed ? "repair" : "rebuild";
  const firstTime = !plugin.settings.journalMarkerIntroShown;
  const go = await askJournalMarkerRepair(plugin.app, { mode, firstTime, notes: [file.path] });
  if (firstTime) { plugin.settings.journalMarkerIntroShown = true; await plugin.saveSettings(); }
  if (!go) return plugin.notice(t("分区标记没动；补上分区标记和 --- 分割线后再整理"));
  const next = fixed || stripJournalLayout(base);
  if (!await plugin.writeJournal(file, base, next)) return plugin.notice(t("日记刚有变化，请再整理一次"));
  return retry ? retry() : plugin.organizeJournal(file);
}

// 「现在整理一次」遇到分区标记坏了：能无损自愈的直接修，其余列出坏掉的日记问一次，修好再重跑。
export async function logNowWithMarkerGuard(plugin, options) {
  const r = await plugin.autoLog.logNow(options);
  if (!r?.error || !(r.errorCode === JOURNAL_LAYOUT_INCOMPLETE || isJournalLayoutIncompleteError(r.error))) return r;
  const broken = await plugin.brokenJournals();
  if (!broken.length) return r;
  const needAsk = [];
  for (const item of broken) {
    const healed = plugin.autoHealJournalMarkers(item.base);
    if (healed) await plugin.writeJournal(item.file, item.base, healed);
    else needAsk.push(item);
  }
  if (!needAsk.length) return plugin.autoLog.logNow(options);
  const firstTime = !plugin.settings.journalMarkerIntroShown;
  const go = await askJournalMarkerRepair(plugin.app, { mode: "rebuild", firstTime, notes: needAsk.map((x) => x.file.path) });
  if (firstTime) { plugin.settings.journalMarkerIntroShown = true; await plugin.saveSettings(); }
  if (!go) { plugin.notice(t("分区标记没动；补上分区标记和 --- 分割线后再整理")); return r; }
  for (const { file, base } of needAsk) {
    const next = repairJournalLayout(base, configuredJournalLayout(plugin.settings)) || stripJournalLayout(base);
    await plugin.writeJournal(file, base, next);
  }
  return plugin.autoLog.logNow(options);
}

// 最近这些天的日记里，分区标记坏掉的那几篇。
export async function brokenJournals(plugin) {
  const days = new Set([dayKeyToday(plugin.settings), ...Object.keys(plugin.settings.autoLogState || {})]);
  const out = [];
  for (const day of [...days].sort().slice(-14)) {
    const file = plugin.autoLog.journalFile(day);
    if (!file) continue;
    const base = await plugin.readNote(file.path);
    try { readJournalLayout(base); } catch { out.push({ file, base }); }
  }
  return out;
}

// Move finished AI blocks into an archive note the user picks.
export async function archiveCompletedJournal(plugin) {
  const file = plugin.journalTarget();
  if (!file) return plugin.notice(t("请先打开日记"));
  const base = await plugin.readNote(file.path);
  const plan = await plugin.journalPlan(file, base);
  if (!plan.done.some((entry) => entry.ai)) return plugin.notice(t("没有可归档的 AI 任务"));
  new ArchiveTargetModal(plugin.app, plugin, file, base, plan).open();
}

// ⌘⇧D: flip the block under the cursor to DONE and move it into the finished
// band at the top of the journal, in one undoable edit.
export async function markDoneAndArchive(plugin, editor, view) {
  const file = view?.file;
  if (!file) return;
  const base = editor.getValue();
  const lines = base.split("\n");
  const at = J.taskLineAt(lines, editor.getCursor().line);
  if (at < 0) return plugin.notice(t("光标要放在一个列表项里"));
  const part = J.splitTask(lines[at]);
  if (!part) return plugin.notice(t("光标要放在一个列表项里"));

  // Journals can live at the vault root, where the parent path is "/" and the
  // computed path has no folder part at all.
  const target = journalPath(plugin.app, plugin.journalSync.cfg);
  const folder = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
  const parent = file.parent?.path === "/" ? "" : (file.parent?.path || "");
  if (parent !== folder) return plugin.notice(t("这个快捷键只在日记里用"));

  const head = J.flipToDone(lines[at]);
  if (!head) return plugin.notice(t("这一条已经是 DONE 了"));
  const editedLines = [...lines.slice(0, at), head, ...lines.slice(at + 1)];
  plugin.journalSync?.finalizeTaskClock?.(editedLines, at);
  const edited = editedLines.join("\n");

  const plan = await plugin.journalPlan(file, edited);
  // When the layout has nothing to move, the flip itself is still the edit, so
  // `next` falls back to `edited`; writeJournal diffs against the editor text,
  // not against the intermediate string.
  const next = renderJournal(plan);
  const nextText = next === edited ? edited : next;
  if (!await plugin.writeJournal(file, base, nextText)) return plugin.notice(t("日记刚有变化，请重试"));
  const moved = nextText.split("\n").findIndex((line) => J.stripBlockId(line).trim() === J.stripBlockId(head).trim());
  if (moved >= 0) editor.setCursor({ line: moved, ch: 0 });
  plugin.refreshUI();
}

export async function archiveJournalTo(plugin, file, base, plan, target) {
  try {
    const result = await archiveCompletedTo(plugin, file, base, plan, { path: target, order: plugin.settings.archiveOrder || "prepend" });
    plugin.refreshUI();
    plugin.notice(t("已归档 {count} 个 AI 任务到 {path}", { count: result.moved, path: result.target.path }));
  } catch (e) {
    plugin.notice(e.message);
  }
}

export async function jumpRunningProject(plugin) {
  const file = plugin.journalSync.todayJournal();
  if (!file) return plugin.notice(t("今天的日记还没有创建"));
  const text = await plugin.readNote(file.path);
  const custom = readJournalLayout(text);
  const heading = custom ? custom.sections.active.start - 1 : text.split("\n").findIndex(line => [ACTIVE_HEADING, ...LEGACY_HEADINGS].includes(line.trim()));
  const map = plugin.lineMap(file.path, text);
  const tasks = J.runningTaskLines(text, map.sessionByParent, Object.values(plugin.jobs).filter(job => job.path === file.path));
  const line = heading >= 0 ? heading : tasks[0]?.line;
  if (line === undefined) return plugin.notice(t("今天日记里还没有正在做的区域或运行中的 AI 任务"));
  const target = { line };
  const leaf = plugin.app.workspace.getLeaf(false);
  await leaf.openFile(file, { active: true, eState: { line: target.line } });
  leaf.view.setEphemeralState?.({ line: target.line, focus: true });
  const editor = leaf.view.editor;
  if (editor) {
    editor.setCursor({ line: target.line, ch: 0 });
    editor.scrollIntoView({ from: { line: target.line, ch: 0 }, to: { line: target.line, ch: 0 } }, true);
    editor.focus();
  }
}

export function openSessionForEditor(plugin, editor, view) {
  if (!view || !view.file) return;
  const filePath = view.file.path, line = editor.getCursor().line;
  const map = plugin.lineMap(filePath, editor.cm.state.doc);
  const s = map.sessionByParent.get(line);
  if (!s) {
    const text = editor.getLine(line);
    const job = plugin.jobAtLine(filePath, line, text);
    if (job) return plugin.openJob(job.id);
  }
  if (!s) return plugin.notice(t("这一行下面没有 🔗 绑定"));
  return plugin.openSession(s.agent, s.sid, s.app, s);
}

export function cancelJob(plugin, id) {
  if (!id) return;
  plugin.delegator.cancel(id);
  plugin.refreshUI();
}

export function cancelProjectJobs(plugin, projectId, jobIds = []) {
  const ids = new Set(jobIds || []);
  if (!ids.size) {
    for (const job of Object.values(plugin.jobs || {})) {
      if (!activeJob(job)) continue;
      const proj = resolveSessionProject({ cwd: job.cwd }) || STANDALONE_PROJECT_ID;
      const root = normalizeProjectRoot(job.cwd);
      if (proj === projectId || (root && root === projectId)) ids.add(job.id);
    }
  }
  let stopped = 0;
  for (const id of ids) {
    if (plugin.delegator.runners.has(id) || activeJob(plugin.jobs[id])) {
      plugin.delegator.cancel(id);
      stopped += 1;
    }
  }
  if (stopped) plugin.notice(t("已停止该项目的 {n} 个活跃任务", { n: stopped }));
  else plugin.notice(t("该项目没有可停止的活跃任务"));
  plugin.refreshUI();
}

export function openProjectWorkbench(plugin, opts = {}) {
  new ProjectWorkbenchModal(plugin.app, plugin, opts).open();
}

export function toggleTaskBoardAt(plugin, editor, view) {
  if (!view?.file || !editor?.cm) return;
  const text = editor.getValue();
  const cursorLine = editor.getCursor().line;
  const groups = extractTaskBoardGroups(text, {
    trackedIds: plugin.recordTrackedIds ? plugin.recordTrackedIds() : new Set(),
    trigger: mentionTrigger(plugin),
    fileBoard: Boolean(plugin.settings?.taskBoardFiles?.[view.file.path]),
  });
  const hit = groups.find((g) => g.line === cursorLine)
    || groups.find((g) => cursorLine >= g.line && cursorLine <= g.endLine);
  if (!hit) return plugin.notice(t("请把光标放在包含 2 个以上子任务的父任务上"));
  const next = taskBoardMode(plugin.settings, hit) === "board" ? "outline" : "board";
  editor.cm.dispatch({ effects: setTaskBoardEffect.of({ key: hit.key, mode: next }) });
}

export function goToAncestor(plugin, cmView, top = false) {
  if (!cmView) return false;
  const doc = cmView.state.doc;
  const lines = doc.toString().split("\n");
  const headLine = doc.lineAt(cmView.state.selection.main.head).number - 1;
  const from = itemLineFor(lines, headLine);
  if (from < 0) {
    plugin.notice(t("不在列表里"));
    return false;
  }
  let target = parentItem(lines, from);
  if (target < 0) {
    plugin.notice(t("已经是顶层"));
    return false;
  }
  if (top) {
    for (let p = parentItem(lines, target); p >= 0; p = parentItem(lines, p)) target = p;
  }
  const line = doc.line(target + 1);
  const span = contentSpan(line.text);
  cmView.dispatch({
    selection: { anchor: line.from + span.to },
    scrollIntoView: true,
  });
  cmView.focus?.();
  return true;
}

export function groupRows(plugin, cmView) {
  if (!cmView) return false;
  const doc = cmView.state.doc;
  const lines = doc.toString().split("\n");
  const ranges = selectionLineRanges(doc, cmView.state.selection);
  const useTab = plugin.app?.vault?.getConfig?.("useTab") !== false;
  const tabSize = Number(plugin.app?.vault?.getConfig?.("tabSize")) || 4;
  const unit = useTab ? "\t" : " ".repeat(tabSize);
  const edit = groupRowsEdit(lines, ranges, unit);
  if (!edit) {
    plugin.notice(t("不在列表里"));
    return false;
  }
  const from = doc.line(edit.startLine + 1).from;
  const to = doc.line(edit.endLine + 1).to;
  cmView.dispatch({
    changes: { from, to, insert: edit.insertText },
    selection: { anchor: from + edit.cursorOffset },
    scrollIntoView: true,
  });
  cmView.focus?.();
  return true;
}

export function openBatchStatusAt(plugin, editor) {
  if (!editor?.cm) return null;
  return openBatchStatusMenu(plugin, editor);
}

export async function writeVaultFile(plugin, targetPath, content) {
  const { path: pathStr, file } = await plugin.ensureNoteFile(targetPath, content);
  if (file && plugin.app.vault.getAbstractFileByPath(pathStr)) {
    const cur = await plugin.app.vault.read(file).catch(() => null);
    if (cur !== content) await plugin.app.vault.modify(file, content);
  }
  return { path: pathStr, file };
}

export async function ensureNoteFile(plugin, targetPath, content = "") {
  const raw = String(targetPath || "").trim();
  const pathStr = raw ? (/\.md$/i.test(raw) ? raw : `${raw}.md`) : journalPath(plugin.app, plugin.settings);
  let file = plugin.app.vault.getAbstractFileByPath(pathStr);
  if (file) return { path: pathStr, file };
  const parts = pathStr.split("/");
  parts.pop();
  let dir = "";
  for (const part of parts) {
    dir = dir ? `${dir}/${part}` : part;
    if (!plugin.app.vault.getAbstractFileByPath(dir)) await plugin.app.vault.createFolder(dir);
  }
  file = await plugin.app.vault.create(pathStr, content);
  return { path: pathStr, file };
}

export async function restoreNautilusAgentBar(plugin) {
  const p = path.join(plugin.vaultPath, vaultConfigDir(plugin.app), "plugins", "nautilus-spiral", "data.json");
  try {
    const data = JSON.parse(await fsp.readFile(p, "utf8"));
    if (data.agentStatus !== true) {
      data.agentStatus = true;
      await fsp.writeFile(p, JSON.stringify(data, null, 1), "utf8");
    }
  } catch { /* not installed */ }
  const naut = plugin.app.plugins && plugin.app.plugins.plugins && plugin.app.plugins.plugins["nautilus-spiral"];
  if (naut && naut.settings) {
    naut.settings.agentStatus = true;
    try { await naut.saveData?.(naut.settings); } catch { /* best-effort */ }
    try { naut.tickAgents?.(); } catch { /* best-effort */ }
  }
  plugin.notice(t("已恢复螺旋日程右下角的 Agent 汇总"), 6000);
}

export async function hideNautilusAgentBar(plugin) {
  if (process.platform !== "darwin" || isDesktopHost(plugin.app) || plugin.settings.menuBarHideNautilus === false) return;
  const p = path.join(plugin.vaultPath, vaultConfigDir(plugin.app), "plugins", "nautilus-spiral", "data.json");
  let data = null;
  try { data = JSON.parse(await fsp.readFile(p, "utf8")); } catch { /* not installed */ }
  let changed = false;
  if (data && data.agentStatus !== false) {
    try { await fsp.copyFile(p, p + `.agent-deck-backup-${Date.now()}`); } catch { /* best-effort */ }
    data.agentStatus = false;
    try { await fsp.writeFile(p, JSON.stringify(data, null, 1), "utf8"); changed = true; } catch { /* keep going */ }
  }
  const naut = plugin.app.plugins && plugin.app.plugins.plugins && plugin.app.plugins.plugins["nautilus-spiral"];
  if (naut && naut.settings) {
    if (naut.settings.agentStatus !== false) changed = true;
    naut.settings.agentStatus = false;
    try { await naut.saveData?.(naut.settings); } catch { /* best-effort */ }
    try { naut.tickAgents?.(); } catch { /* the bar may not be built yet */ }
  }
  if (changed && !plugin.settings.menuBarMigrated) {
    plugin.settings.menuBarMigrated = true;
    await plugin.saveSettings();
    plugin.notice(t("已把右下角的 Agent 汇总移到 macOS 菜单栏；螺旋日程的 Agent 汇总也已关闭。"), 9000);
  } else if (!plugin.settings.menuBarMigrated) {
    plugin.settings.menuBarMigrated = true;
    await plugin.saveSettings();
  }
}

export function getOwnJournalPolicy(plugin) {
  return normalizeJournalPolicy(plugin.settings.journalPolicy, {
    legacyAutoCreate: plugin.settings.journalAutoCreate !== false,
  });
}

export function getJournalPolicy(plugin) {
  const own = plugin.getOwnJournalPolicy();
  const spiral = plugin.app?.plugins?.plugins?.["nautilus-spiral"];
  const peerRaw = typeof spiral?.getOwnJournalPolicy === "function" ? spiral.getOwnJournalPolicy() : null;
  if (!peerRaw) return own;
  const peer = normalizeJournalPolicy(peerRaw);
  const peerWins = (peer.configured && !own.configured)
    || (peer.updatedAt > own.updatedAt && (peer.configured || !own.configured));
  if (peerWins) {
    plugin.settings.journalPolicy = { ...peer };
    plugin.settings.journalAutoCreate = peer.mode === "auto";
    plugin.saveSettings().catch(() => {});
    return peer;
  }
  return own;
}

export async function applySharedJournalPolicy(plugin, policy, { from = "" } = {}) {
  if (from === "agent-deck" || !policy) return;
  const incoming = normalizeJournalPolicy(policy);
  const own = plugin.getOwnJournalPolicy();
  if (own.configured && incoming.updatedAt > 0 && own.updatedAt > incoming.updatedAt) return;
  const same = own.configured === incoming.configured
    && own.mode === incoming.mode
    && own.templateSource === incoming.templateSource
    && own.templatePath === incoming.templatePath
    && own.templateText === incoming.templateText
    && own.aiPlacement === incoming.aiPlacement
    && own.aiAnchorHeading === incoming.aiAnchorHeading
    && own.updatedAt === incoming.updatedAt;
  if (same) return;
  plugin.settings.journalPolicy = { ...incoming };
  plugin.settings.journalAutoCreate = incoming.mode === "auto";
  await plugin.saveSettings();
  if (plugin.app.setting?.activeTab === plugin.settingTab && plugin.settingTab.containerEl?.isConnected) {
    plugin.settingTab.display();
  }
}

export async function updateJournalPolicy(plugin, patch = {}) {
  const cur = plugin.getJournalPolicy();
  const next = normalizeJournalPolicy({
    ...DEFAULT_JOURNAL_POLICY,
    ...cur,
    ...patch,
    configured: patch.configured ?? true,
    updatedAt: Number(patch.updatedAt) || Date.now(),
  });
  plugin.settings.journalPolicy = { ...next };
  plugin.settings.journalAutoCreate = next.mode === "auto";
  await plugin.saveSettings();
  const spiral = plugin.app?.plugins?.plugins?.["nautilus-spiral"];
  try { await spiral?.applySharedJournalPolicy?.(next, { from: "agent-deck" }); } catch { /* peer sync best-effort */ }
  try { plugin.app?.workspace?.trigger?.("shared:journal-policy-changed", { from: "agent-deck", policy: next }); } catch { /* ignore */ }
  return next;
}

export async function promptJournalPolicyIfNeeded(plugin, { day = "", targetPath = "", caller = "agent-deck", manualTrigger = false } = {}) {
  const policy = plugin.getJournalPolicy();
  if (policy.configured && !manualTrigger) return { saved: true, policy };
  const dayStr = day || dayKeyToday(plugin.settings);
  const pathStr = targetPath || journalPath(plugin.app, plugin.settings, dayStr);
  return openSharedJournalSetupModal(plugin, {
    day: dayStr,
    targetPath: pathStr,
    caller,
    manualTrigger,
  });
}
