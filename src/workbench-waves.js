// Agent Deck — project workbench wave & steward multi-stage orchestration.

import { AGENTS, truncate } from "./constants.js";
import { blockAt, ancestorLines, findLink } from "./delegation.js";
import { uninstalledAgentsFor } from "./delegation-runners.js";
import { folderExists, resolveProjectForTask } from "./project-folders.js";
import { dispatchRefresh } from "./editor.js";
import { mentionTrigger } from "./task-mentions.js";
import { updateNote } from "./note-updates.js";
import { defaultDestination, destinations } from "./workflow.js";
import { safeRun } from "./runtime-guard.js";
import { judgeWave, newFindings, syncSeen, STEWARD_WATCH_MS } from "./steward-watch.js";
import * as J from "./journal.js";
import {
  extractTaskBoardGroups,
  buildTaskBoardModel,
  formatWorkbenchTasksMarkdown,
  insertWorkbenchBlockLines,
  classifyTaskStatusColumn,
  buildBoardSiblingContext,
  delegableAgents,
  limitAgentsFromSessions,
  resolveStewardConfig,
  createWorkbenchWave,
  syncWaveWithState,
  collectWaveWorkerReports,
  buildStewardPrompt,
  parseStewardOutcome,
  isQuotaOrProviderErrorText,
  extractStewardFallbackSummary,
  updateTaskBlockStatusById,
  setTaskBlockKeywordById,
  appendSubtasksToParentBlock,
  setTaskBoardCardAgent,
  findActiveWaveForBoard,
  isTerminalWorkerState,
  queuedStageMapForWave,
  MAX_STEWARD_ROUNDS,
} from "./project-workbench.js";
import { t } from "./i18n.js";

export async function writeWorkbenchTasks(plugin, { path = "", line = -1, parentTitle = "", subtasks = [], enableBoard = true } = {}) {
  const ensured = await plugin.ensureNoteFile(path);
  const targetPath = ensured.path;
  const activeSubtasks = (subtasks || []).filter((s) => s && s.checked !== false && String(s.title || "").trim());
  if (!activeSubtasks.length) throw new Error(t("没有可写入的子任务"));

  let parentLine = -1;
  let parentBlockId = "";
  let subtaskLines = [];
  let finalLines = [];

  await updateNote(plugin, targetPath, (before) => {
    const lines = before ? before.split("\n") : [];
    const existingBlock = line >= 0 ? blockAt(lines, line) : null;
    if (existingBlock) {
      const ensuredParent = J.ensureBlockId(lines[existingBlock.start], J.makeBlockId("", "ad", J.readableSlug(parentTitle || lines[existingBlock.start] || "")));
      lines[existingBlock.start] = ensuredParent.line;
      parentBlockId = ensuredParent.blockId;
      const indent = (/^\s*/.exec(lines[existingBlock.start]) || [""])[0];
      const childIndentStr = J.childIndent(lines, existingBlock.start).slice(indent.length) || "\t";
      const snippet = formatWorkbenchTasksMarkdown({
        parentTitle,
        subtasks: activeSubtasks,
        indent,
        childIndentStr,
        includeParent: false,
        assignBlockIds: true,
      });
      const inserted = snippet.split("\n");
      let insertAt = existingBlock.end + 1;
      while (insertAt > existingBlock.start + 1 && !lines[insertAt - 1].trim()) insertAt -= 1;
      lines.splice(insertAt, 0, ...inserted);
      parentLine = existingBlock.start;
      subtaskLines = [];
      let cursor = insertAt;
      for (const item of activeSubtasks) {
        subtaskLines.push({
          line: cursor,
          blockId: J.blockIdOf(lines[cursor]),
          agent: item.agent,
          destination: item.destination,
          stage: Math.max(1, Number(item.stage) || 1),
          title: item.title,
        });
        cursor += 1 + (item.detail && item.detail.trim() ? 1 : 0);
      }
    } else {
      const snippet = formatWorkbenchTasksMarkdown({
        parentTitle,
        subtasks: activeSubtasks,
        indent: "",
        childIndentStr: "\t",
        includeParent: true,
        assignBlockIds: true,
      });
      const inserted = snippet.split("\n");
      const placed = insertWorkbenchBlockLines(lines, inserted);
      lines.splice(0, lines.length, ...placed.lines);
      parentLine = placed.parentLine;
      parentBlockId = J.blockIdOf(lines[parentLine]);
      subtaskLines = [];
      let cursor = parentLine + 1;
      for (const item of activeSubtasks) {
        subtaskLines.push({
          line: cursor,
          blockId: J.blockIdOf(lines[cursor]),
          agent: item.agent,
          destination: item.destination,
          stage: Math.max(1, Number(item.stage) || 1),
          title: item.title,
        });
        cursor += 1 + (item.detail && item.detail.trim() ? 1 : 0);
      }
    }
    finalLines = lines;
    return lines.join("\n");
  });

  if (enableBoard && parentLine >= 0) {
    const afterText = await plugin.readNote(targetPath);
    finalLines = afterText.split("\n");
    const groups = extractTaskBoardGroups(afterText, {
      trackedIds: plugin.recordTrackedIds ? plugin.recordTrackedIds() : new Set(),
      trigger: mentionTrigger(plugin),
    });
    const grp = groups.find((g) => g.line === parentLine);
    if (grp) {
      const views = (plugin.settings.taskBoardViews ||= {});
      views[grp.key] = "board";
      if (grp.stableKey) views[grp.stableKey] = "board";
      await plugin.saveSettings();
      await dispatchRefresh(plugin);
    }
  }

  if (!plugin.viewForPath(targetPath) && plugin.app.workspace.getLeaf) {
    await plugin.openMirrorSource(targetPath, Math.max(0, parentLine));
  }

  return { path: targetPath, lines: finalLines, parentLine, parentBlockId, subtaskLines };
}

export async function dispatchWorkbenchTasks(plugin, {
  path,
  lines,
  subtaskLines = [],
  cwd = "",
  parentTitle = "",
  parentBlockId = "",
  projectName = "",
  goal = "",
  steward = null,
  round = 1,
  skipConfirmFirst = false,
} = {}) {
  const file = plugin.app.vault.getAbstractFileByPath(path);
  if (!file) throw new Error(t("找不到目标笔记：{path}", { path }));
  const freshLines = lines || (await plugin.readNote(path)).split("\n");
  const tasks = subtaskLines
    .map((item) => {
      const idx = item.blockId ? freshLines.findIndex((l) => J.blockIdOf(l) === item.blockId) : -1;
      const lineIdx = idx >= 0 ? idx : item.line;
      const block = lineIdx >= 0 ? blockAt(freshLines, lineIdx) : null;
      return block ? { item: { ...item, line: lineIdx }, block } : null;
    })
    .filter(Boolean);
  if (!tasks.length) return;

  const byStage = new Map();
  for (const entry of tasks) {
    const st = Math.max(1, Number(entry.item.stage) || 1);
    if (!byStage.has(st)) byStage.set(st, []);
    byStage.get(st).push(entry);
  }
  const stageKeys = [...byStage.keys()].sort((a, b) => a - b);
  const firstStage = stageKeys[0];
  const currentTasks = byStage.get(firstStage) || [];
  const totalStages = stageKeys.length;
  const queuedStages = stageKeys.slice(1).map((st) => ({
    stage: st,
    tasks: byStage.get(st).map(({ item, block }) => ({
      blockId: item.blockId || J.blockIdOf(freshLines[block.start]),
      line: item.line,
      title: item.title,
      agent: item.agent,
      destination: item.destination || "",
    })),
  }));

  const siblingModel = tasks.length > 1
    ? {
        title: parentTitle || t("协作项目"),
        columns: [{
          id: "todo",
          cards: tasks.map(({ item }) => ({
            line: item.line,
            title: item.title,
            agent: item.agent,
            stage: Math.max(1, Number(item.stage) || 1),
          })),
        }],
      }
    : null;
  const results = await Promise.allSettled(
    currentTasks.map(({ item, block }) => {
      const boardContext = item.boardContext || (siblingModel
        ? buildBoardSiblingContext(siblingModel, item.line, { stage: firstStage, totalStages })
        : "");
      return plugin.delegator.delegate({
        ignoreMention: true,
        file,
        lines: freshLines,
        block,
        agent: item.agent,
        destination: item.destination,
        cwd: cwd || undefined,
        projectName: projectName || undefined,
        ...(skipConfirmFirst ? { skipConfirmFirst: true } : {}),
        ...(boardContext ? { boardContext } : {}),
      });
    }),
  );
  const failed = results.filter((r) => r.status === "rejected");
  const okCount = results.length - failed.length;
  const stewardCfg = steward && steward.enabled !== false && steward.agent ? steward : null;
  if (okCount && queuedStages.length && stewardCfg) {
    plugin.notice(t("已派发第 1 批 {n} 个协作子任务（共 {stages} 批）；全部完成后将由管家 {agent} 汇总推进", {
      n: okCount,
      stages: totalStages,
      agent: AGENTS[stewardCfg.agent]?.short || stewardCfg.agent,
    }));
  } else if (okCount && queuedStages.length) {
    plugin.notice(t("已派发第 1 批 {n} 个协作子任务（共 {stages} 批），完成后自动推进下一批", {
      n: okCount,
      stages: totalStages,
    }));
  } else if (okCount && stewardCfg) {
    plugin.notice(t("已并发派发 {n} 个协作子任务；完成后将由管家 {agent} 汇总推进", {
      n: okCount,
      agent: AGENTS[stewardCfg.agent]?.short || stewardCfg.agent,
    }));
  } else if (okCount) {
    plugin.notice(t("已并发派发 {n} 个协作子任务", { n: okCount }));
  }
  if (failed.length) {
    const firstErr = failed[0].reason?.message || String(failed[0].reason || "");
    plugin.notice(t("{n} 个子任务派发失败：{err}", { n: failed.length, err: firstErr }), 8000);
  }

  if (okCount > 0 && (stewardCfg || queuedStages.length > 0)) {
    const workers = currentTasks.map(({ item, block }, idx) => {
      const r = results[idx];
      const job = r.status === "fulfilled" ? r.value : null;
      return {
        jobId: job?.id || "",
        blockId: item.blockId || job?.blockId || J.blockIdOf(freshLines[block.start]),
        line: item.line,
        title: item.title,
        agent: item.agent,
        state: r.status === "fulfilled" ? (job?.state || "running") : "error",
        error: r.status === "rejected" ? (r.reason?.message || String(r.reason || "")) : "",
        sessionId: job?.sessionId || "",
      };
    });
    const wave = createWorkbenchWave({
      path,
      parentBlockId,
      parentTitle: parentTitle || t("协作项目"),
      projectName,
      goal: goal || parentTitle || t("协作项目"),
      cwd,
      round,
      stage: firstStage,
      totalStages,
      queuedStages,
      skipConfirmFirst,
      steward: stewardCfg || { enabled: false, agent: "", destination: "background", autoContinue: false },
      workers,
    });
    plugin.settings.workbenchWaves ||= {};
    plugin.settings.workbenchWaves[wave.id] = wave;
    if (parentBlockId || parentTitle) {
      await updateNote(plugin, path, (text) => updateTaskBlockStatusById(text, {
        blockId: parentBlockId,
        title: parentTitle,
        targetColumn: "doing",
        onlyFromColumns: ["todo"],
      })).catch(() => {});
    }
    await plugin.saveSettings();
    await plugin.syncWorkbenchWaves();
  }
  plugin.refreshUI();
}

export async function dispatchBoardGroup(plugin, path, parentLine, { model: providedModel = null } = {}) {
  const file = plugin.app.vault.getAbstractFileByPath(path);
  if (!file) return plugin.notice(t("找不到这篇笔记"));
  let text = await plugin.readNote(path);
  let lines = text.split("\n");
  const fileBoard = Boolean(plugin.settings?.taskBoardFiles?.[path]);
  const groups = extractTaskBoardGroups(text, {
    trackedIds: plugin.recordTrackedIds ? plugin.recordTrackedIds() : new Set(),
    trigger: mentionTrigger(plugin),
    fileBoard,
  });
  const grp = groups.find((g) => g.line === parentLine);
  if (!grp) return;
  let parentBlockId = grp.fileBoard ? "" : J.blockIdOf(lines[parentLine]);
  const existingWave = findActiveWaveForBoard(plugin.settings.workbenchWaves, {
    path,
    parentBlockId,
    parentTitle: grp.title,
  });
  const queuedByBlockId = queuedStageMapForWave(existingWave);
  const initialModel = providedModel || buildTaskBoardModel(grp, plugin, { queuedStagesByBlockId: queuedByBlockId });
  const pendingInitial = initialModel.columns
    .flatMap((c) => c.cards)
    .filter((c) => c.column === "todo" && !c.hasLink && !c.activeJob && !c.isMirror && !c.queuedStage);
  if (!pendingInitial.length) return plugin.notice(t("没有待派发的 TODO 子任务"));

  // 并发派发前一次性给父行（非文件级看板）和所有缺失块号的待派发子卡补齐稳定 ^blockId，防并发 writeLink 互相偏移。
  const needParentId = !grp.fileBoard && !parentBlockId;
  const needCardIds = pendingInitial.filter((c) => !c.blockId && !J.blockIdOf(lines[c.line]));
  const assignedCardIds = new Map();
  if (needParentId || needCardIds.length) {
    const parentGen = needParentId ? J.makeBlockId("", "ad", J.readableSlug(grp?.title || "")) : "";
    for (const card of needCardIds) {
      assignedCardIds.set(card.line, J.makeBlockId("", card.agent || "ad", J.readableSlug(card.title || "")));
    }
    await updateNote(plugin, path, (cur) => {
      const curLines = cur.split("\n");
      if (needParentId && curLines[parentLine]) {
        const ensured = J.ensureBlockId(curLines[parentLine], parentGen);
        curLines[parentLine] = ensured.line;
        parentBlockId = ensured.blockId;
      }
      for (const [cardLine, bid] of assignedCardIds.entries()) {
        if (!curLines[cardLine]) continue;
        const ensured = J.ensureBlockId(curLines[cardLine], bid);
        curLines[cardLine] = ensured.line;
        assignedCardIds.set(cardLine, ensured.blockId);
      }
      return curLines.join("\n");
    });
    text = await plugin.readNote(path);
    lines = text.split("\n");
  }

  const freshGroups = extractTaskBoardGroups(text, {
    trackedIds: plugin.recordTrackedIds ? plugin.recordTrackedIds() : new Set(),
    trigger: mentionTrigger(plugin),
    fileBoard,
  });
  const freshGrp = freshGroups.find((g) => g.line === parentLine) || grp;
  const model = buildTaskBoardModel(freshGrp, plugin, { queuedStagesByBlockId: queuedByBlockId });
  const pending = model.columns
    .flatMap((c) => c.cards)
    .filter((c) => c.column === "todo" && !c.hasLink && !c.activeJob && !c.isMirror && !c.queuedStage);
  if (!pending.length) return plugin.notice(t("没有待派发的 TODO 子任务"));

  const available = delegableAgents(plugin);
  const limitAgents = limitAgentsFromSessions(plugin.liveSessions?.({ hours: 6 }) || []);
  const uninstalledAgents = uninstalledAgentsFor(plugin, available);
  const preferredDefault = plugin.defaultTarget?.() || "";
  const healthyFallback = (preferredDefault && available.includes(preferredDefault) && !uninstalledAgents.has(preferredDefault) && !limitAgents.has(preferredDefault) ? preferredDefault : "")
    || available.find((id) => !uninstalledAgents.has(id) && !limitAgents.has(id))
    || available.find((id) => !uninstalledAgents.has(id))
    || preferredDefault
    || available[0]
    || "claude";
  const subtaskLines = pending.map((card) => ({
    line: card.line,
    blockId: card.blockId || J.blockIdOf(lines[card.line]) || assignedCardIds.get(card.line) || "",
    agent: card.agent || healthyFallback,
    destination: undefined,
    stage: 1,
    title: card.title,
    boardContext: buildBoardSiblingContext(model, card.line),
  }));
  const projectHint = plugin.settings?.autoProjectFolder === false
    ? null
    : resolveProjectForTask({
        settings: plugin.settings,
        notePath: path,
        contextLines: ancestorLines(lines, parentLine),
        blockText: lines[parentLine] || model.title || "",
      });
  const waveCwd = !projectHint && existingWave?.cwd && folderExists(existingWave.cwd) ? existingWave.cwd : "";
  const resolvedProjectName = projectHint?.name || (waveCwd ? (existingWave?.projectName || "") : "");
  const resolvedCwd = projectHint?.path || waveCwd || "";
  const activeRunningWave = existingWave && (existingWave.state === "waiting" || existingWave.state === "running");
  const steward = activeRunningWave
    ? { enabled: false }
    : resolveStewardConfig(plugin.settings, {
        projectName: resolvedProjectName,
        availableAgents: available,
        limitAgents,
        uninstalledAgents,
        defaultAgent: plugin.defaultTarget?.(),
      });
  const skipConfirmFirst = plugin.settings?.projectTeams?.skipConfirmFirst !== false;
  await plugin.dispatchWorkbenchTasks({
    path,
    lines,
    subtaskLines,
    cwd: resolvedCwd,
    projectName: resolvedProjectName,
    parentTitle: model.title,
    parentBlockId,
    goal: model.title,
    skipConfirmFirst,
    steward: steward.enabled ? { ...steward, destination: "background" } : { enabled: false },
  });
}

export async function onWorkbenchJobSettled(plugin, job) {
  if (!job || plugin._unloaded) return;
  const waves = plugin.settings.workbenchWaves || {};
  for (const wave of Object.values(waves)) {
    if (!wave) continue;
    if (wave.state === "running" && wave.steward?.jobId === job.id) {
      await plugin.finalizeStewardWave(wave, job);
      return;
    }
    if (wave.state === "waiting" && (wave.workers || []).some((w) => w.jobId === job.id || (job.blockId && w.blockId === job.blockId))) {
      if (job.state === "done" && isQuotaOrProviderErrorText(job.result || "")) {
        job.state = "error";
        job.error = truncate(String(job.result || "").trim(), 180);
      }
      const blockId = job.blockId || wave.workers.find((w) => w.jobId === job.id || (job.blockId && w.blockId === job.blockId))?.blockId || "";
      if (blockId && wave.path) {
        const targetKw = job.state === "done"
          ? (job.awaitingReply && wave.skipConfirmFirst === false ? "NEEDOK" : "TOREVIEW")
          : job.state === "error"
            ? "ERRORED"
            : job.state === "cancelled"
              ? "CANCELED"
              : "";
        if (targetKw) {
          await updateNote(plugin, wave.path, (text) => setTaskBlockKeywordById(text, {
            blockId,
            title: job.name,
            keyword: targetKw,
            onlyIfKeywords: ["DELEGATED", "DOING", "TODO", "NEEDOK"],
          })).catch(() => {});
        }
      }
    }
  }
  await plugin.syncWorkbenchWaves();
}

export async function syncWorkbenchWaves(plugin) {
  if (plugin._unloaded) return;
  const waves = plugin.settings.workbenchWaves || {};
  let dirty = false;
  const toAdvance = [];
  const toLaunch = [];
  const toComplete = [];
  const toFinalize = [];
  for (const wave of Object.values(waves)) {
    if (!wave) continue;
    if (wave.state === "waiting") {
      const synced = syncWaveWithState(wave, plugin.jobs, plugin.usage?.meta);
      if (synced.changed) dirty = true;
      if (synced.allSettled) {
        if (Array.isArray(wave.queuedStages) && wave.queuedStages.length) toAdvance.push(wave.id);
        else if (wave.steward?.enabled !== false) {
          const allDone = [...(wave.completedWorkers || []), ...(wave.workers || [])].some((w) => w.state === "done");
          if (!allDone) {
            wave.state = "error";
            wave.error = t("本批全部子任务未完成，已暂停自动汇总；可点「重派失败项」恢复，或手动启动管家汇总");
            wave.updatedAt = Date.now();
            dirty = true;
          } else {
            toLaunch.push(wave.id);
          }
        } else toComplete.push(wave);
      }
    } else if (wave.state === "running" && wave.steward?.jobId) {
      const sJob = plugin.jobs?.[wave.steward.jobId];
      if (sJob && isTerminalWorkerState(sJob.state)) {
        toFinalize.push({ wave, job: sJob });
      }
    }
  }
  if (dirty) {
    await plugin.saveSettings();
    plugin.refreshUI();
  }
  for (const waveId of toAdvance) await plugin.advanceWaveToNextStage(waveId);
  for (const waveId of toLaunch) await plugin.launchStewardForWave(waveId);
  for (const wave of toComplete) await plugin.completeWaveWithoutSteward(wave);
  for (const { wave, job } of toFinalize) await plugin.finalizeStewardWave(wave, job);
}

export async function completeWaveWithoutSteward(plugin, wave) {
  if (!wave || wave.state !== "waiting" || plugin._unloaded) return;
  const allWorkers = [...(wave.completedWorkers || []), ...(wave.workers || [])];
  const failCount = allWorkers.filter((w) => w.state === "error" || w.state === "cancelled").length;
  if (failCount > 0) {
    wave.state = "error";
    wave.error = t("有 {n} 个子任务未完成，请在看板检查并重新派发", { n: failCount });
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();
    plugin.notice(`⚠️ ${wave.error}`, 8000);
    return;
  }
  wave.state = "done";
  wave.error = "";
  wave.updatedAt = Date.now();
  if (wave.path && (wave.parentBlockId || wave.parentTitle)) {
    await updateNote(plugin, wave.path, (text) => updateTaskBlockStatusById(text, {
      blockId: wave.parentBlockId,
      title: wave.parentTitle,
      targetColumn: "review",
      onlyFromColumns: ["todo", "doing"],
    })).catch(() => {});
  }
  await plugin.saveSettings();
  plugin.refreshUI();
  plugin.notice(t("✅ 全部 {stages} 批协作子任务已完成", { stages: wave.totalStages || 1 }), 6000);
}

export async function advanceWaveToNextStage(plugin, waveId, { force = false } = {}) {
  if (plugin._unloaded) return;
  const wave = plugin.settings.workbenchWaves?.[waveId];
  if (!wave || !["waiting", "error"].includes(wave.state) || (wave.state === "error" && !force) || !Array.isArray(wave.queuedStages) || !wave.queuedStages.length) return;
  if (plugin._launchingWaves.has(waveId)) return;
  const synced = syncWaveWithState(wave, plugin.jobs, plugin.usage?.meta);
  if (!force && !synced.allSettled) return;

  plugin._launchingWaves.add(waveId);
  let shouldSyncAfter = false;
  try {
    const file = plugin.app.vault.getAbstractFileByPath(wave.path);
    if (!file) {
      wave.state = "error";
      wave.error = t("找不到目标笔记：{path}", { path: wave.path });
      wave.updatedAt = Date.now();
      await plugin.saveSettings();
      plugin.refreshUI();
      return;
    }

    const failedWorkers = (wave.workers || []).filter((w) => w.state === "error" || w.state === "cancelled");
    const anySucceeded = (wave.workers || []).some((w) => w.state === "done");
    if (!force && failedWorkers.length > 0) {
      wave.state = "error";
      wave.error = !anySucceeded
        ? t("第 {stage} 批全部子任务未完成，已暂停推进后续阶段；可点「重派失败项」恢复", { stage: wave.stage || 1 })
        : t("第 {stage} 批有 {n} 个子任务未完成，已暂停推进下一批；可点「重派失败项」或跳过失败继续", { stage: wave.stage || 1, n: failedWorkers.length });
      wave.updatedAt = Date.now();
      await plugin.saveSettings();
      plugin.refreshUI();
      plugin.notice(`⚠️ ${wave.error}`, 8000);
      return;
    }

    wave.state = "waiting";
    wave.error = "";
    const noteText = await plugin.readNote(wave.path);
    const batchReports = collectWaveWorkerReports({ workers: wave.workers }, { jobs: plugin.jobs, metaMap: plugin.usage?.meta, noteText, vaultPath: plugin.vaultPath });
    wave.completedWorkers ||= [];
    const seenCompleted = new Set(wave.completedWorkers.map((w) => w.jobId || w.blockId || `${w.line}:${w.title}`));
    for (const w of wave.workers || []) {
      const key = w.jobId || w.blockId || `${w.line}:${w.title}`;
      if (!seenCompleted.has(key)) {
        seenCompleted.add(key);
        wave.completedWorkers.push({ ...w });
      }
    }

    const prevStage = wave.stage || 1;
    const nextStage = wave.queuedStages.shift();
    const freshLines = noteText.split("\n");
    const nextTasks = (nextStage?.tasks || [])
      .map((item) => {
        const idx = item.blockId ? freshLines.findIndex((l) => J.blockIdOf(l) === item.blockId) : item.line;
        const lineIdx = idx >= 0 ? idx : item.line;
        const block = lineIdx >= 0 ? blockAt(freshLines, lineIdx) : null;
        if (!block) return null;
        const curKw = J.kwLine(freshLines[block.start])?.kw || "";
        if (classifyTaskStatusColumn(curKw) === "done") return null;
        if (findLink(freshLines, block)) return null;
        return { item: { ...item, line: lineIdx }, block };
      })
      .filter(Boolean);

    if (!nextTasks.length) {
      wave.updatedAt = Date.now();
      await plugin.saveSettings();
      shouldSyncAfter = true;
      return;
    }

    const upstreamReports = collectWaveWorkerReports({ workers: wave.completedWorkers }, { jobs: plugin.jobs, metaMap: plugin.usage?.meta, noteText, vaultPath: plugin.vaultPath });
    const siblingModel = {
      title: wave.parentTitle || t("协作项目"),
      columns: [{
        id: "todo",
        cards: nextTasks.map(({ item }) => ({
          line: item.line,
          title: item.title,
          agent: item.agent,
          stage: nextStage.stage,
        })),
      }],
    };

    const results = await Promise.allSettled(
      nextTasks.map(({ item, block }) => {
        const boardContext = buildBoardSiblingContext(siblingModel, item.line, {
          upstreamReports,
          stage: nextStage.stage,
          totalStages: wave.totalStages || nextStage.stage,
        });
        return plugin.delegator.delegate({
          ignoreMention: true,
          ...(wave.skipConfirmFirst ? { skipConfirmFirst: true } : {}),
          file,
          lines: freshLines,
          block,
          agent: item.agent,
          destination: item.destination || undefined,
          cwd: wave.cwd || undefined,
          projectName: wave.projectName || undefined,
          ...(boardContext ? { boardContext } : {}),
        });
      }),
    );

    wave.stage = nextStage.stage;
    wave.workers = nextTasks.map(({ item, block }, idx) => {
      const r = results[idx];
      const job = r.status === "fulfilled" ? r.value : null;
      return {
        jobId: job?.id || "",
        blockId: item.blockId || job?.blockId || J.blockIdOf(freshLines[block.start]),
        line: item.line,
        title: item.title,
        agent: item.agent,
        state: r.status === "fulfilled" ? (job?.state || "running") : "error",
        error: r.status === "rejected" ? (r.reason?.message || String(r.reason || "")) : "",
        sessionId: job?.sessionId || "",
        result: "",
        endedAt: 0,
      };
    });
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();
    const okCount = results.filter((r) => r.status === "fulfilled").length;
    if (okCount) {
      plugin.notice(t("🚀 第 {prev} 批已完成，自动派发第 {stage}/{total} 批（{n} 个子任务）", {
        prev: prevStage,
        stage: nextStage.stage,
        total: wave.totalStages || nextStage.stage,
        n: okCount,
      }), 7000);
    }
    if (batchReports.length) shouldSyncAfter = true;
  } finally {
    plugin._launchingWaves.delete(waveId);
  }
  if (shouldSyncAfter) await plugin.syncWorkbenchWaves();
}

// 管家：开着看护时每 5 分钟看一眼波次，谁长时间没输出就提醒一次并写回子卡。
// 只看「卡住」：出错由看板关键字写回、待授权由 attention 弹通知，这里再报一遍就是噪音。
export function startStewardWatch(plugin) {
  plugin._timers?.clear?.(plugin._stewardTimer);
  plugin._stewardTimer = null;
  if (plugin._unloaded || !plugin.settings.stewardWatch) return;
  const run = () => safeRun("steward:watch", () => plugin.stewardWatchTick());
  plugin._stewardTimer = typeof plugin._timers?.setInterval === "function" ? plugin._timers.setInterval(run, STEWARD_WATCH_MS) : setInterval(run, STEWARD_WATCH_MS);
}

export async function stewardWatchTick(plugin) {
  if (plugin._unloaded || !plugin.settings.stewardWatch) return { notified: 0 };
  const waves = plugin.settings.workbenchWaves || {};
  let dirty = false;
  const done = [];
  for (const wave of Object.values(waves)) {
    if (!wave || !["waiting", "running"].includes(wave.state)) continue;
    const findings = judgeWave(wave, { jobs: plugin.jobs, metaMap: plugin.usage?.meta, now: Date.now() });
    const fresh = newFindings(wave, findings);
    const before = JSON.stringify(wave.watchSeen || {});
    syncSeen(wave, findings);
    if (JSON.stringify(wave.watchSeen || {}) !== before) dirty = true;
    for (const finding of fresh) {
      if (finding.kind !== "stuck") continue; // 出错 / 等授权各自有主
      await plugin.writeStewardStuckLine(wave, finding);
      const title = truncate(finding.title || t("这一项"), 24);
      plugin.notice(t("管家：{title} 已经 {minutes} 分钟没有输出，先看一眼再说", { title, minutes: String(finding.minutes) }), 8000);
      done.push({ waveId: wave.id, jobId: finding.worker?.jobId || "", minutes: finding.minutes });
    }
  }
  if (dirty) await plugin.saveSettings();
  return { notified: done.length, findings: done };
}

// 写回子卡下面一行，只陈述事实；同一句在同一块里只写一次。
export async function writeStewardStuckLine(plugin, wave, finding) {
  if (!wave?.path) return false;
  const title = truncate(finding.title || finding.job?.name || t("这一项"), 40);
  const text = t("⚠️ 管家：{title} 已经 {minutes} 分钟没有输出（最后动静：{at}）", {
    title,
    minutes: String(finding.minutes),
    at: new Date(finding.lastAt).toLocaleString("zh-CN", { hour12: false }),
  });
  const blockId = finding.worker?.blockId || "";
  const name = finding.job?.name || finding.title || "";
  let wrote = false;
  await updateNote(plugin, wave.path, (raw) => {
    const lines = raw.split("\n");
    const byId = blockId ? lines.findIndex((l) => J.blockIdOf(l) === blockId) : -1;
    const idx = byId >= 0 ? byId : lines.findIndex((l) => {
      const kw = J.kwLine(l);
      return kw && name && kw.body.includes(name);
    });
    if (idx < 0) return raw;
    const end = J.subtreeEnd(lines, idx);
    if (lines.slice(idx, end + 1).some((l) => l.includes("⚠️ 管家：") && l.includes(title))) return raw;
    const indent = (/^[ \t]*/.exec(lines[idx]) || [""])[0] + "\t";
    lines.splice(idx + 1, 0, `${indent}- ${text}`);
    wrote = true;
    return lines.join("\n");
  });
  return wrote;
}

export async function launchStewardForWave(plugin, waveId, { force = false } = {}) {
  if (plugin._unloaded) return;
  const wave = plugin.settings.workbenchWaves?.[waveId];
  if (!wave || wave.state !== "waiting") return;
  if (plugin._launchingWaves.has(waveId)) return;
  const synced = syncWaveWithState(wave, plugin.jobs, plugin.usage?.meta);
  if (!force && !synced.allSettled) return;

  const file = plugin.app.vault.getAbstractFileByPath(wave.path);
  if (!file) {
    wave.state = "error";
    wave.error = t("找不到目标笔记：{path}", { path: wave.path });
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();
    return;
  }

  plugin._launchingWaves.add(waveId);
  wave.state = "running";
  wave.error = "";
  wave.updatedAt = Date.now();
  await plugin.saveSettings();
  plugin.refreshUI();

  try {
    const noteText = await plugin.readNote(wave.path);
    const reports = collectWaveWorkerReports(wave, { jobs: plugin.jobs, metaMap: plugin.usage?.meta, noteText, vaultPath: plugin.vaultPath });
    const available = delegableAgents(plugin);
    const limited = limitAgentsFromSessions(plugin.liveSessions?.({ hours: 6 }) || []);
    const uninstalled = uninstalledAgentsFor(plugin, available);
    const healthyFallback = available.find((id) => !uninstalled.has(id) && !limited.has(id))
      || available.find((id) => !uninstalled.has(id))
      || available[0]
      || "claude";
    const stewardAgent = available.includes(wave.steward?.agent) ? wave.steward.agent : healthyFallback;
    wave.steward.agent = stewardAgent;

    const stewardPrompt = buildStewardPrompt({
      wave,
      reports,
      projectName: wave.projectName,
      availableAgents: available,
    });
    const stewardTitle = wave.round > 1
      ? t("🧭 管家汇总与推进（第 {n} 轮）", { n: wave.round })
      : t("🧭 管家汇总与推进");
    const stewardBlockId = J.makeBlockId("", stewardAgent, J.readableSlug(wave.parentTitle || stewardTitle));

    let insertedInfo = null;
    await updateNote(plugin, wave.path, (text) => {
      const res = appendSubtasksToParentBlock(text, {
        parentBlockId: wave.parentBlockId,
        parentTitle: wave.parentTitle,
        subtasks: [{ title: stewardTitle, agent: stewardAgent, blockId: stewardBlockId }],
        assignBlockIds: true,
        keyword: "TODO",
      });
      insertedInfo = res;
      return res.text;
    });

    if (!insertedInfo?.addedLines?.length) {
      throw new Error(t("找不到父任务块，无法写入管家任务"));
    }

    const freshLines = (await plugin.readNote(wave.path)).split("\n");
    const idx = freshLines.findIndex((l) => J.blockIdOf(l) === stewardBlockId);
    const block = idx >= 0 ? blockAt(freshLines, idx) : null;
    if (!block) throw new Error(t("找不到已写入的管家任务行"));

    const stewardJob = await plugin.delegator.delegate({
      ignoreMention: true,
      skipConfirmFirst: true,
      file,
      lines: freshLines,
      block,
      agent: stewardAgent,
      destination: wave.steward.destination || "background",
      cwd: wave.cwd || undefined,
      projectName: wave.projectName || undefined,
      boardContext: stewardPrompt,
    });

    wave.steward.jobId = stewardJob?.id || "";
    wave.steward.blockId = stewardBlockId;
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();
    plugin.notice(t("🧭 队员已全部完成，管家 {agent} 开始汇总并继续推进", {
      agent: AGENTS[stewardAgent]?.short || stewardAgent,
    }), 8000);

    if (stewardJob && isTerminalWorkerState(stewardJob.state)) {
      await plugin.finalizeStewardWave(wave, stewardJob);
    }
  } catch (e) {
    wave.state = "error";
    wave.error = String(e?.message || e || t("未知错误"));
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();
    plugin.notice(t("⚠️ 管家汇总启动失败：{err}", { err: wave.error }), 8000);
  } finally {
    plugin._launchingWaves.delete(waveId);
  }
}

export async function finalizeStewardWave(plugin, wave, stewardJob) {
  if (!wave || wave.state !== "running" || plugin._unloaded) return;
  if (plugin._finalizingWaves.has(wave.id)) return;
  plugin._finalizingWaves.add(wave.id);
  try {
    if (stewardJob.state === "error") {
      if (wave.steward?.blockId && wave.path) {
        await updateNote(plugin, wave.path, (text) => setTaskBlockKeywordById(text, {
          blockId: wave.steward.blockId,
          keyword: "ERRORED",
          onlyIfKeywords: ["DELEGATED", "DOING", "TODO"],
        })).catch(() => {});
      }
      wave.state = "error";
      wave.error = stewardJob.error || t("管家执行失败");
      wave.updatedAt = Date.now();
      await plugin.saveSettings();
      plugin.refreshUI();
      plugin.notice(t("⚠️ 管家汇总失败：{err}", { err: wave.error }), 8000);
      return;
    }

    if (stewardJob.state === "cancelled") {
      if (wave.steward?.blockId && wave.path) {
        await updateNote(plugin, wave.path, (text) => setTaskBlockKeywordById(text, {
          blockId: wave.steward.blockId,
          keyword: "CANCELED",
          onlyIfKeywords: ["DELEGATED", "DOING", "TODO"],
        })).catch(() => {});
      }
      wave.state = "cancelled";
      wave.updatedAt = Date.now();
      await plugin.saveSettings();
      plugin.refreshUI();
      return;
    }

    const available = delegableAgents(plugin);
    const raw = stewardJob.result || stewardJob.lastText || "";
    const outcome = parseStewardOutcome(raw, {
      availableAgents: available,
      defaultAgent: wave.steward?.agent || plugin.defaultTarget?.() || "claude",
    });
    if (!outcome && (!raw.trim() || isQuotaOrProviderErrorText(raw))) {
      const errMsg = truncate(raw.trim() || t("管家未返回有效汇总内容"), 180);
      if (wave.steward?.blockId && wave.path) {
        await updateNote(plugin, wave.path, (text) => setTaskBlockKeywordById(text, {
          blockId: wave.steward.blockId,
          keyword: "ERRORED",
          onlyIfKeywords: ["DELEGATED", "DOING", "TODO"],
        })).catch(() => {});
      }
      wave.state = "error";
      wave.error = errMsg;
      wave.updatedAt = Date.now();
      await plugin.saveSettings();
      plugin.refreshUI();
      plugin.notice(t("⚠️ 管家汇总失败：{err}", { err: wave.error }), 8000);
      return;
    }
    const nextTasks = outcome?.nextTasks || [];
    let addedNextLines = [];

    if (wave.path) {
      await updateNote(plugin, wave.path, (text) => {
        let next = text;
        if (wave.steward?.blockId) {
          next = setTaskBlockKeywordById(next, {
            blockId: wave.steward.blockId,
            keyword: outcome?.status === "needs-review" ? "NEEDOK" : "DONE",
            onlyIfKeywords: ["DELEGATED", "DOING", "TODO"],
          });
        }
        for (const w of [...(wave.completedWorkers || []), ...(wave.workers || [])]) {
          if (w.state === "done" && w.blockId) {
            next = setTaskBlockKeywordById(next, {
              blockId: w.blockId,
              title: w.title,
              keyword: "DONE",
              onlyIfKeywords: ["TOREVIEW", "DELEGATED"],
            });
          }
        }
        if (nextTasks.length) {
          const appended = appendSubtasksToParentBlock(next, {
            parentBlockId: wave.parentBlockId,
            parentTitle: wave.parentTitle,
            subtasks: nextTasks,
            assignBlockIds: true,
            keyword: "TODO",
          });
          next = appended.text;
          addedNextLines = appended.addedLines || [];
        } else {
          const allWorkers = [...(wave.completedWorkers || []), ...(wave.workers || [])];
          const hasFailed = allWorkers.some((w) => w.state === "error" || w.state === "cancelled");
          const parentTargetKw = outcome?.status === "needs-review"
            ? "NEEDOK"
            : (outcome?.status === "done" || !hasFailed ? "TOREVIEW" : "");
          if (parentTargetKw) {
            next = setTaskBlockKeywordById(next, {
              blockId: wave.parentBlockId,
              title: wave.parentTitle,
              keyword: parentTargetKw,
              onlyIfKeywords: ["TODO", "DOING"],
            });
          }
        }
        return next;
      }).catch((e) => console.error("[agent-deck] finalizeStewardWave note update", e));
    }

    wave.state = "done";
    wave.summary = outcome?.summary || extractStewardFallbackSummary(raw);
    wave.nextTaskCount = addedNextLines.length;
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();

    if (addedNextLines.length) {
      if (wave.steward?.autoContinue && (wave.round || 1) < MAX_STEWARD_ROUNDS) {
        plugin.notice(t("🧭 管家已完成第 {round} 轮汇总，自动续派 {n} 条后续任务", {
          round: wave.round || 1,
          n: addedNextLines.length,
        }), 8000);
        await plugin.dispatchWorkbenchTasks({
          path: wave.path,
          subtaskLines: addedNextLines.map((item) => ({
            ...item,
            destination: item.destination || (destinations(item.agent).some((d) => d.id === "background")
              ? "background"
              : defaultDestination(plugin, item.agent)),
          })),
          cwd: wave.cwd,
          parentTitle: wave.parentTitle,
          parentBlockId: wave.parentBlockId,
          projectName: wave.projectName,
          goal: wave.goal,
          steward: {
            enabled: true,
            agent: wave.steward.agent,
            destination: wave.steward.destination || "background",
            autoContinue: wave.steward.autoContinue,
          },
          round: (wave.round || 1) + 1,
          skipConfirmFirst: true,
        });
      } else {
        plugin.notice(t("🧭 管家已完成汇总，并生成 {n} 条后续 TODO（可在看板继续派发）", {
          n: addedNextLines.length,
        }), 8000);
      }
    } else {
      plugin.notice(wave.summary
        ? t("🧭 管家已完成汇总：{summary}", { summary: wave.summary })
        : t("🧭 管家已完成本轮汇总与推进"), 8000);
    }
  } finally {
    plugin._finalizingWaves.delete(wave.id);
  }
}

export async function retryStewardWave(plugin, waveId, { agent = "" } = {}) {
  const wave = plugin.settings.workbenchWaves?.[waveId];
  if (!wave) return;
  if (agent && delegableAgents(plugin).includes(agent)) {
    wave.steward.enabled = true;
    wave.steward.agent = agent;
    const dests = destinations(agent);
    wave.steward.destination = dests.some((d) => d.id === "background") ? "background" : defaultDestination(plugin, agent);
  }
  wave.state = "waiting";
  wave.error = "";
  wave.steward.jobId = "";
  wave.steward.blockId = "";
  wave.updatedAt = Date.now();
  await plugin.saveSettings();
  return plugin.launchStewardForWave(waveId, { force: true });
}

export async function cancelWorkbenchWave(plugin, waveId) {
  const wave = plugin.settings.workbenchWaves?.[waveId];
  if (!wave) return;
  if (wave.state === "running" && wave.steward?.jobId) {
    plugin.delegator.cancel(wave.steward.jobId);
  }
  wave.state = "cancelled";
  wave.queuedStages = [];
  wave.updatedAt = Date.now();
  plugin.refreshUI();
  await plugin.saveSettings();
}

export async function retryFailedWaveWorkers(plugin, waveId) {
  const wave = plugin.settings.workbenchWaves?.[waveId];
  if (!wave || !wave.path || plugin._unloaded) return;
  const failed = (wave.workers || []).filter((w) => w && (w.state === "error" || w.state === "cancelled"));
  if (!failed.length) return plugin.notice(t("没有需要重派的失败子任务"));
  const file = plugin.app.vault.getAbstractFileByPath(wave.path);
  if (!file) return plugin.notice(t("找不到目标笔记：{path}", { path: wave.path }));

  const available = delegableAgents(plugin);
  const limited = limitAgentsFromSessions(plugin.liveSessions?.({ hours: 6 }) || []);
  const uninstalled = uninstalledAgentsFor(plugin, available);
  const healthy = available.filter((id) => !uninstalled.has(id) && !limited.has(id));
  const fallbackPool = healthy.length ? healthy : available.filter((id) => !uninstalled.has(id));
  const trigger = mentionTrigger(plugin);

  let noteText = await plugin.readNote(wave.path);
  let lines = noteText.split("\n");
  const dispatches = [];
  let swapCursor = 0;

  for (const worker of failed) {
    const idx = worker.blockId
      ? lines.findIndex((l) => J.blockIdOf(l) === worker.blockId)
      : (worker.line >= 0 && worker.line < lines.length ? worker.line : -1);
    if (idx < 0) continue;
    const shouldSwap = uninstalled.has(worker.agent)
      || limited.has(worker.agent)
      || isQuotaOrProviderErrorText(worker.result || worker.error || "");
    let nextAgent = worker.agent;
    if (shouldSwap && fallbackPool.length) {
      const alts = fallbackPool.filter((id) => id !== worker.agent);
      const pool = alts.length ? alts : fallbackPool;
      nextAgent = pool[swapCursor % pool.length];
      swapCursor += 1;
    } else if (!available.includes(nextAgent)) {
      nextAgent = fallbackPool[0] || available[0] || nextAgent;
    }
    if (nextAgent && nextAgent !== worker.agent) {
      await updateNote(plugin, wave.path, (cur) => {
        const curLines = cur.split("\n");
        const curIdx = worker.blockId ? curLines.findIndex((l) => J.blockIdOf(l) === worker.blockId) : idx;
        return curIdx >= 0 ? setTaskBoardCardAgent(cur, curIdx, nextAgent, trigger) : cur;
      });
    }
    dispatches.push({ worker, nextAgent });
  }
  if (!dispatches.length) return plugin.notice(t("找不到可重派的失败子任务行"));

  noteText = await plugin.readNote(wave.path);
  lines = noteText.split("\n");
  const resolveWorkerLine = (w) => {
    const byId = w?.blockId ? lines.findIndex((l) => J.blockIdOf(l) === w.blockId) : -1;
    return byId >= 0 ? byId : (Number.isInteger(w?.line) ? w.line : -1);
  };
  const upstreamReports = (wave.completedWorkers || []).length
    ? collectWaveWorkerReports({ workers: wave.completedWorkers }, { jobs: plugin.jobs, metaMap: plugin.usage?.meta, noteText, vaultPath: plugin.vaultPath })
    : [];
  const siblingModel = {
    title: wave.parentTitle || t("协作项目"),
    columns: [{
      id: "todo",
      cards: (wave.workers || []).map((w) => ({
        line: resolveWorkerLine(w),
        title: w.title,
        agent: dispatches.find((d) => d.worker === w)?.nextAgent || w.agent,
        stage: wave.stage || 1,
      })),
    }],
  };

  let restarted = 0;
  for (const { worker, nextAgent } of dispatches) {
    const idx = resolveWorkerLine(worker);
    const block = idx >= 0 ? blockAt(lines, idx) : null;
    if (!block) continue;
    const boardContext = buildBoardSiblingContext(siblingModel, idx, {
      upstreamReports,
      stage: wave.stage || 1,
      totalStages: wave.totalStages || 1,
    });
    try {
      const job = await plugin.delegator.delegate({
        ignoreMention: true,
        newSession: true,
        ...(wave.skipConfirmFirst ? { skipConfirmFirst: true } : {}),
        file,
        lines,
        block,
        agent: nextAgent,
        destination: worker.destination || undefined,
        cwd: wave.cwd || undefined,
        projectName: wave.projectName || undefined,
        ...(boardContext ? { boardContext } : {}),
      });
      worker.jobId = job?.id || "";
      worker.agent = job?.agent || nextAgent;
      worker.blockId = job?.blockId || worker.blockId || J.blockIdOf(lines[block.start]);
      worker.sessionId = job?.sessionId || "";
      worker.state = job?.state || "running";
      worker.result = "";
      worker.error = "";
      worker.endedAt = 0;
      restarted += 1;
    } catch (e) {
      worker.error = String(e?.message || e);
    }
  }

  if (restarted > 0) {
    wave.state = "waiting";
    wave.error = "";
    if (wave.steward) {
      wave.steward.jobId = "";
      wave.steward.blockId = "";
    }
    wave.updatedAt = Date.now();
    await plugin.saveSettings();
    plugin.refreshUI();
    plugin.notice(t("🔄 已重新派发 {n} 个失败子任务", { n: restarted }));
    await plugin.syncWorkbenchWaves();
  }
}

export async function dismissWorkbenchWave(plugin, waveId) {
  const wave = plugin.settings.workbenchWaves?.[waveId];
  if (!wave) return;
  wave.dismissed = true;
  wave.updatedAt = Date.now();
  plugin.refreshUI();
  await plugin.saveSettings();
}
