// Pure state, report, prompt, and note-mutation helpers for workbench collaboration waves.

import { AGENTS, truncate } from "../constants.js";
import { currentLanguage } from "../i18n.js";
import * as J from "../journal/index.js";
import { QUOTA_ERROR_RE } from "../llm.js";
import { detectEol, normalizeEol, restoreEol } from "../infra/platform.js";
import { resolveRoleAgent } from "./session-groups.js";
import { classifyTaskStatusColumn, cleanBoardCardTitle, moveTaskBoardCardStatus } from "./fractal-board-model.js";

export const MAX_STEWARD_ROUNDS = 2;

export function extractJsonObject(raw) {
  const text = String(raw || "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return JSON.parse(candidate.slice(start, end + 1));
}

export function resolveStewardConfig(
  settings = {},
  { presetId = "", projectName = "", availableAgents = [], limitAgents = new Set(), uninstalledAgents = new Set(), defaultAgent = "" } = {},
) {
  const stewards = settings?.projectTeams?.stewards || {};
  const byProject = stewards.byProject || {};
  const byPreset = stewards.byPreset || {};
  const cfg = (projectName && byProject[projectName])
    || (presetId && byPreset[presetId])
    || stewards.default
    || {};
  const preferred = cfg.agent || defaultAgent || "claude";
  const resolved = resolveRoleAgent(preferred, {
    availableAgents,
    limitAgents,
    uninstalledAgents,
    fallbackAgent: defaultAgent || "claude",
  });
  return {
    enabled: cfg.enabled !== false,
    agent: resolved.agent,
    fallbackFrom: resolved.fallbackFrom,
    limited: resolved.limited,
    uninstalled: resolved.uninstalled,
    autoContinue: cfg.autoContinue === true,
  };
}

export function isTerminalWorkerState(state = "") {
  return state === "done" || state === "error" || state === "cancelled";
}

export function createWorkbenchWave({
  id = "",
  path = "",
  parentBlockId = "",
  parentTitle = "",
  projectName = "",
  goal = "",
  cwd = "",
  round = 1,
  stage = 1,
  totalStages = 1,
  queuedStages = [],
  completedWorkers = [],
  skipConfirmFirst = false,
  steward = {},
  workers = [],
} = {}) {
  const now = Date.now();
  return {
    id: id || `wave-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    path: String(path || ""),
    parentBlockId: String(parentBlockId || ""),
    parentTitle: String(parentTitle || ""),
    projectName: String(projectName || ""),
    goal: String(goal || parentTitle || ""),
    cwd: String(cwd || ""),
    round: Math.max(1, Number(round) || 1),
    stage: Math.max(1, Number(stage) || 1),
    totalStages: Math.max(1, Number(totalStages) || 1),
    skipConfirmFirst: Boolean(skipConfirmFirst),
    queuedStages: Array.isArray(queuedStages)
      ? queuedStages.map((s) => ({
          stage: Math.max(1, Number(s?.stage) || 1),
          tasks: Array.isArray(s?.tasks)
            ? s.tasks.map((tItem) => ({
                blockId: String(tItem?.blockId || ""),
                line: Number.isInteger(tItem?.line) ? tItem.line : -1,
                title: String(tItem?.title || ""),
                agent: String(tItem?.agent || ""),
                destination: String(tItem?.destination || ""),
              }))
            : [],
        })).filter((s) => s.tasks.length > 0)
      : [],
    completedWorkers: Array.isArray(completedWorkers) ? [...completedWorkers] : [],
    state: "waiting",
    createdAt: now,
    updatedAt: now,
    summary: "",
    error: "",
    nextTaskCount: 0,
    steward: {
      enabled: steward.enabled !== false,
      agent: String(steward.agent || "claude"),
      destination: String(steward.destination || "background"),
      autoContinue: steward.autoContinue === true,
      jobId: "",
      blockId: "",
    },
    workers: (workers || []).map((w) => ({
      jobId: String(w.jobId || ""),
      blockId: String(w.blockId || ""),
      line: Number.isInteger(w.line) ? w.line : -1,
      title: String(w.title || ""),
      agent: String(w.agent || ""),
      state: String(w.state || "running"),
      result: String(w.result || ""),
      error: String(w.error || ""),
      sessionId: String(w.sessionId || ""),
      endedAt: Number(w.endedAt) || 0,
    })),
  };
}

function resolveSyncedWorkerState(worker, job, metaMap, { respectAwaitingReply = false } = {}) {
  if (!job) {
    return {
      blockId: worker.blockId || "",
      state: worker.state || "running",
      result: worker.result || "",
      error: worker.error || "",
      sessionId: worker.sessionId || "",
      endedAt: worker.endedAt || 0,
      awaitingReply: false,
    };
  }
  const sid = job.sessionId || worker.sessionId || "";
  const blockId = job.blockId || worker.blockId || "";
  const meta = sid && metaMap ? metaMap.get(sid) : null;
  let state = job.state || worker.state || "running";
  let result = job.result || worker.result || "";
  let error = job.error || worker.error || "";
  let endedAt = job.endedAt || worker.endedAt || 0;
  let awaitingReply = Boolean(respectAwaitingReply && job.awaitingReply);
  if (awaitingReply && meta && (meta.rounds?.length || 0) > (job.awaitingReplyRounds || 1) && meta.state !== "run") {
    awaitingReply = false;
    result = meta.rounds.at(-1)?.said || meta.lastText || result;
  }

  if (job.handoff && state === "bound" && meta) {
    const hasReply = Boolean(meta.rounds?.some((r) => r?.said) || meta.lastText);
    if (meta.state === "done" || meta.state === "error" || meta.state === "cancelled" || (meta.state === "wait" && hasReply)) {
      state = meta.state === "error" ? "error" : (meta.state === "cancelled" ? "cancelled" : "done");
      endedAt = endedAt || meta.lastAt || Date.now();
    }
  } else if (state === "starting" || state === "running" || state === "needs-approval" || state === "bound" || (awaitingReply && state === "done")) {
    state = "running";
  }

  if (!result && meta) {
    result = meta.rounds?.at(-1)?.said || meta.lastText || "";
  }
  if (!result && Array.isArray(job.conversation)) {
    const lastAssistant = [...job.conversation].reverse().find((m) => m?.role === "assistant" && m.text);
    if (lastAssistant) result = lastAssistant.text;
  }
  if (state === "done" && isQuotaOrProviderErrorText(result)) {
    state = "error";
    error = error || truncate(String(result || "").trim(), 180);
  }
  return { blockId, state, result, error, sessionId: sid, endedAt, awaitingReply };
}

export function syncWaveWithState(wave, jobs = {}, metaMap = null) {
  if (!wave || !Array.isArray(wave.workers)) {
    return { wave, changed: false, allSettled: false, counts: { total: 0, done: 0, error: 0, cancelled: 0, running: 0 } };
  }
  let changed = false;
  const respectAwaitingReply = wave.skipConfirmFirst === false;
  const allJobs = Object.values(jobs || {});
  for (const worker of wave.workers) {
    let job = worker.jobId ? jobs?.[worker.jobId] : null;
    if (worker.blockId) {
      const baseStarted = job?.startedAt || 0;
      const newer = allJobs
        .filter((j) => j && j.blockId === worker.blockId && j.id !== worker.jobId && (j.startedAt || 0) > baseStarted)
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
      if (newer) {
        worker.jobId = newer.id;
        worker.agent = newer.agent || worker.agent;
        worker.sessionId = newer.sessionId || "";
        worker.error = "";
        worker.result = "";
        worker.endedAt = 0;
        job = newer;
        changed = true;
      }
    }
    const next = resolveSyncedWorkerState(worker, job, metaMap, { respectAwaitingReply });
    if (
      next.state !== worker.state ||
      next.sessionId !== worker.sessionId ||
      (next.blockId && next.blockId !== worker.blockId) ||
      (next.result && next.result !== worker.result) ||
      (next.error && next.error !== worker.error)
    ) {
      worker.state = next.state;
      worker.sessionId = next.sessionId;
      if (next.blockId) worker.blockId = next.blockId;
      if (next.result) worker.result = next.result;
      if (next.error) worker.error = next.error;
      if (next.endedAt) worker.endedAt = next.endedAt;
      changed = true;
    }
  }
  const total = wave.workers.length;
  const done = wave.workers.filter((w) => w.state === "done").length;
  const error = wave.workers.filter((w) => w.state === "error").length;
  const cancelled = wave.workers.filter((w) => w.state === "cancelled").length;
  const running = total - done - error - cancelled;
  if (changed) wave.updatedAt = Date.now();
  return {
    wave,
    changed,
    allSettled: total > 0 && running === 0,
    counts: { total, done, error, cancelled, running },
  };
}

function findParentBlockLine(lines, { parentBlockId = "", parentTitle = "" } = {}) {
  if (parentBlockId) {
    const byId = lines.findIndex((l) => J.blockIdOf(l) === parentBlockId);
    if (byId >= 0) return byId;
  }
  if (parentTitle) {
    const target = cleanBoardCardTitle(parentTitle).toLowerCase();
    return lines.findIndex((l) => {
      const kw = J.kwLine(l);
      return kw && cleanBoardCardTitle(kw.body).toLowerCase() === target;
    });
  }
  return -1;
}

export function extractBlockResultText(noteText = "", { blockId = "", title = "", sessionId = "" } = {}) {
  const lines = String(noteText || "").split("\n");
  const idx = findParentBlockLine(lines, { parentBlockId: blockId, parentTitle: title });
  if (idx < 0) return { summary: "", answerLink: "" };
  const baseW = J.width(lines[idx]);
  const comments = [];
  let answerLink = "";
  const shortSid = sessionId ? J.shortSessionId(sessionId) : "";
  for (let i = idx + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (J.width(lines[i]) <= baseW) break;
    const trimmed = lines[i].trim();
    if (sessionId) {
      const turn = /<!--\s*ad-turn:([A-Za-z0-9_-]+):\d+\s*-->/.exec(trimmed);
      if (turn && turn[1] !== sessionId && turn[1] !== shortSid) continue;
    }
    const wikiMatch = /\[\[([^\]|#]*Answers\/[^\]|#]+\.md)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/i.exec(trimmed);
    const mdMatch = /\[[^\]]+\]\(([^)]*Answers\/[^)]+\.md)\)/i.exec(trimmed);
    const matchedLink = (wikiMatch && wikiMatch[1]) || (mdMatch && mdMatch[1]) || "";
    if (matchedLink) answerLink = matchedLink.trim();
    const clean = J.extractConclusionBody(lines[i]);
    if (clean) comments.push(clean);
  }
  return { summary: comments.join("\n"), answerLink };
}

export function collectWaveWorkerReports(wave, { jobs = {}, metaMap = null, noteText = "", vaultPath = "" } = {}) {
  const allWorkers = [];
  const seenKey = new Set();
  for (const w of [...(wave?.completedWorkers || []), ...(wave?.workers || [])]) {
    if (!w) continue;
    const key = w.jobId || w.blockId || `${w.line}:${w.title}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    allWorkers.push(w);
  }
  const cleanVault = String(vaultPath || "").replace(/[\\/]+$/, "");
  return allWorkers.map((worker, idx) => {
    const job = worker.jobId ? jobs?.[worker.jobId] : null;
    const synced = resolveSyncedWorkerState(worker, job, metaMap);
    const noteInfo = noteText
      ? extractBlockResultText(noteText, { blockId: worker.blockId, title: worker.title, sessionId: synced.sessionId })
      : { summary: "", answerLink: "" };
    const answerLink = noteInfo.answerLink || "";
    const cleanLink = String(answerLink || "").replace(/\\/g, "/");
    const isAbs = /^(?:\/|[A-Za-z]:\/)/.test(cleanLink);
    const answerAbsPath = cleanLink && cleanVault && !isAbs
      ? `${cleanVault.replace(/\\/g, "/")}/${cleanLink.replace(/^\/+/, "")}`
      : "";
    const rawOutput = String(synced.result || noteInfo.summary || "").trim();
    return {
      index: idx + 1,
      title: worker.title,
      agent: worker.agent,
      state: synced.state,
      sessionId: synced.sessionId,
      output: truncate(rawOutput, 2000),
      error: String(synced.error || "").trim(),
      answerLink,
      answerAbsPath,
    };
  });
}

export function buildStewardPrompt({ wave, reports = [], projectName = "", availableAgents = [] } = {}) {
  const isEn = currentLanguage() === "en";
  const agentsList = availableAgents.length
    ? availableAgents.map((id) => `${id} (${AGENTS[id]?.name || id})`).join(", ")
    : "claude";
  const round = Math.max(1, Number(wave?.round) || 1);
  if (isEn) {
    const statusLabelsEn = new Map([
      ["done", "Completed"],
      ["error", "Failed"],
      ["cancelled", "Cancelled"],
      ["running", "Running"],
    ]);
    const workerSectionsEn = reports.map((r) => {
      const lines = [`### Worker ${r.index}: ${r.title} (@${r.agent}) — ${statusLabelsEn.get(r.state) || r.state}`];
      if (r.error) lines.push(`- Error: ${r.error}`);
      const archiveRef = r.answerAbsPath || r.answerLink;
      if (archiveRef) lines.push(`- Full archive (read directly): ${archiveRef}`);
      if (r.output) lines.push(`- Output:\n${r.output}`);
      else if (!r.error) lines.push("- Output: (No text output; verify actual working tree changes.)");
      return lines.join("\n");
    }).join("\n\n");
    return [
      `You are the Steward (Coordinator) Agent for this multi-agent wave (round ${round}). Workers have finished this round; collect results, verify what actually landed, and decide the next step.`,
      projectName || wave?.projectName ? `Project: ${projectName || wave.projectName}` : "",
      wave?.cwd ? `Working directory: ${wave.cwd}` : "",
      wave?.goal ? `Overall goal:\n${wave.goal}` : "",
      workerSectionsEn ? `Worker results:\n\n${workerSectionsEn}` : "",
      [
        "Follow these steps and report back:",
        "1. Check actual files/changes against the goal (use git status / git diff --stat in git repos), verify consistency, missing items, conflicts, or unclosed failures, and finish any direct integration checks or small fixes.",
        "2. Provide a concise Round Review & Summary (completed work, key files/artifacts, remaining risks or blockers).",
        "3. End with a JSON code block describing the next decision (at most 6 nextTasks; agent must come from available Agent IDs):",
        `Available Agent IDs: ${agentsList}`,
        '```json\n{"status":"done|continue|needs-review","summary":"one-line summary of this round","nextTasks":[{"title":"next concrete subtask title (<=28 chars)","agent":"agent_id","detail":"acceptance criteria or note (<=80 chars)"}]}\n```',
        '- Set `"status": "done"` and `"nextTasks": []` if the overall goal is complete.',
        '- Set `"status": "continue"` and list `"nextTasks"` if another wave or failure fix is needed.',
        '- Set `"status": "needs-review"` if user approval, design choice, or manual sign-off is required.',
      ].join("\n"),
    ].filter(Boolean).join("\n\n");
  }
  const statusLabels = new Map([
    ["done", "已完成"],
    ["error", "执行失败"],
    ["cancelled", "已取消"],
    ["running", "仍在进行中"],
  ]);
  const workerSections = reports.map((r) => {
    const lines = [`### 队员 ${r.index}：${r.title} (@${r.agent}) — ${statusLabels.get(r.state) || r.state}`];
    if (r.error) lines.push(`- 失败/异常信息：${r.error}`);
    const archiveRef = r.answerAbsPath || r.answerLink;
    if (archiveRef) lines.push(`- 完整问答归档（可直接读取原文）：${archiveRef}`);
    if (r.output) lines.push(`- 执行结果：\n${r.output}`);
    else if (!r.error) lines.push("- 执行结果：（暂无文本输出，请结合工作目录实际变动核查）");
    return lines.join("\n");
  }).join("\n\n");

  return [
    `你是本次多 Agent 协作波次（第 ${round} 轮）的管家 Agent（Coordinator / Steward）。各个队员已经完成本轮执行，请你收集全部结果、核查落地情况并继续推进。`,
    projectName || wave?.projectName ? `项目名称：${projectName || wave.projectName}` : "",
    wave?.cwd ? `工作目录：${wave.cwd}` : "",
    wave?.goal ? `总体目标：\n${wave.goal}` : "",
    workerSections ? `各队员执行结果汇总：\n\n${workerSections}` : "",
    [
      "请你按以下步骤推进并汇报：",
      "1. 对照总体目标与工作目录中的实际文件/代码变动（若为 Git 仓库建议结合 git status / git diff --stat 核实真实改动与验证结果），核查各队员产出是否一致、有无遗漏、冲突或未闭环的失败项；如工作目录中有可直接完成的集成验证、测试或收尾修补，请直接完成并确认结果。",
      "2. 在回答正文给出简明清晰的《本轮验收与汇总结论》（已完成内容、关键产出或文件、待处理风险/卡点）。",
      "3. 在回答最后附一个 JSON 代码块标明下一步决策（nextTasks 最多 6 条，agent 必须从可用 Agent ID 中选择）：",
      `可用 Agent ID：${agentsList}`,
      '```json\n{"status":"done|continue|needs-review","summary":"一句话总结本轮进展与结论","nextTasks":[{"title":"下一步具体子任务标题（不超过28字）","agent":"agent_id","detail":"验收要求或补充说明（不超过80字）"}]}\n```',
      '- 若总体目标已闭环且无需后续派发，设 `"status": "done"` 且 `"nextTasks": []`。',
      '- 若仍需继续推进下一波任务或修复失败子任务，设 `"status": "continue"` 并列出 `"nextTasks"`。',
      '- 若需用户确认权限、方案分歧或人工拍板，设 `"status": "needs-review"`。',
    ].join("\n"),
  ].filter(Boolean).join("\n\n");
}

function extractLastJsonObject(raw = "") {
  const text = String(raw || "").trim();
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      const obj = extractJsonObject(blocks[i][1]);
      if (obj && typeof obj === "object") return obj;
    } catch { /* try previous fenced block */ }
  }
  return extractJsonObject(text);
}

const STEWARD_ERROR_TEXT_RE = /(?:^|\s)(?:⚠\s*)?(?:Individual quota reached|quota exceeded|usage limit(?: reached)?|rate limit(?: exceeded)?|too many requests|authentication required|please upgrade your subscription|insufficient_quota|\bHTTP\s*429\b|\b429\b.*rate|限额已用尽|额度不足|未登录)/i;

export function isQuotaOrProviderErrorText(raw = "") {
  const text = String(raw || "").trim();
  if (!text) return false;
  if (text.length > 600 && text.includes("本轮验收")) return false;
  return STEWARD_ERROR_TEXT_RE.test(text) || (/^(?:⚠|error:|failed:)/i.test(text) && QUOTA_ERROR_RE.test(text));
}

export function extractStewardFallbackSummary(raw = "") {
  const lines = String(raw || "")
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^《.*》$/.test(l));
  const bodyLine = lines.find((l) => !/^#{1,6}\s+/.test(l)) || lines[0] || "";
  const clean = bodyLine.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim();
  return truncate(clean, 140);
}

export function parseStewardOutcome(raw = "", { availableAgents = ["claude"], defaultAgent = "claude" } = {}) {
  let parsed = null;
  try { parsed = extractLastJsonObject(raw); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const rawStatus = String(parsed.status || "").trim().toLowerCase();
  const status = ["done", "continue", "needs-review"].includes(rawStatus) ? rawStatus : "";
  const summary = truncate(String(parsed.summary || "").replace(/\s+/g, " ").trim(), 180);
  const pool = availableAgents.length ? availableAgents : [defaultAgent || "claude"];
  const fallback = pool.includes(defaultAgent) ? defaultAgent : pool[0];
  const nextTasks = Array.isArray(parsed.nextTasks)
    ? parsed.nextTasks.slice(0, 6).map((item) => {
        const title = truncate(String(item?.title || "").replace(/\s+/g, " ").trim(), 48);
        if (!title) return null;
        const rawAgent = String(item?.agent || "").trim().toLowerCase();
        const agent = pool.includes(rawAgent) ? rawAgent : fallback;
        const detail = String(item?.detail || "").replace(/\s+/g, " ").trim().slice(0, 160);
        return { checked: true, title, agent, detail };
      }).filter(Boolean)
    : [];
  if (!status && !summary && !nextTasks.length) return null;
  return {
    status: status || (nextTasks.length ? "continue" : "done"),
    summary,
    nextTasks,
  };
}

export function updateTaskBlockStatusById(text = "", { blockId = "", title = "", targetColumn = "", onlyFromColumns = [] } = {}) {
  if (!targetColumn) return text;
  const raw = String(text || "");
  const eol = detectEol(raw);
  const norm = normalizeEol(raw);
  const lines = norm.split("\n");
  const idx = findParentBlockLine(lines, { parentBlockId: blockId, parentTitle: title });
  if (idx < 0) return text;
  if (Array.isArray(onlyFromColumns) && onlyFromColumns.length) {
    const curKw = J.kwLine(lines[idx])?.kw || "TODO";
    const curCol = classifyTaskStatusColumn(curKw);
    if (!onlyFromColumns.includes(curCol)) return text;
  }
  const moved = moveTaskBoardCardStatus(lines.join("\n"), idx, targetColumn);
  return moved === norm ? text : restoreEol(moved, eol);
}

export function setTaskBlockKeywordById(text = "", { blockId = "", title = "", keyword = "", onlyIfKeywords = [] } = {}) {
  if (!keyword) return text;
  const raw = String(text || "");
  const eol = detectEol(raw);
  const lines = normalizeEol(raw).split("\n");
  const idx = findParentBlockLine(lines, { parentBlockId: blockId, parentTitle: title });
  if (idx < 0) return text;
  const next = J.rewriteTaskLineStatus(lines[idx], keyword, { onlyIfKeywords });
  if (next === null) return text;
  lines[idx] = next;
  return lines.join(eol);
}

export function appendSubtasksToParentBlock(
  text = "",
  { parentBlockId = "", parentTitle = "", subtasks = [], assignBlockIds = true, keyword = "TODO" } = {},
) {
  const active = (subtasks || []).filter((s) => s && s.checked !== false && String(s.title || "").trim());
  const raw = String(text || "");
  const eol = detectEol(raw);
  const lines = normalizeEol(raw).split("\n");
  const parentLine = findParentBlockLine(lines, { parentBlockId, parentTitle });
  if (parentLine < 0 || !active.length) return { text, parentLine, addedLines: [] };
  const childIndent = J.childIndent(lines, parentLine);
  const detailIndent = `${childIndent}\t`;
  const insertAt = J.subtreeLastLine(lines, parentLine) + 1;

  const inserted = [];
  const addedLines = [];
  let cursor = insertAt;
  for (const item of active) {
    const title = String(item.title || "").trim();
    const agent = String(item.agent || "").trim();
    const blockId = item.blockId || (assignBlockIds ? J.makeBlockId("", agent || "ad", "wb") : "");
    const mention = agent ? ` @${agent}` : "";
    const bid = blockId ? ` ^${blockId}` : "";
    inserted.push(`${childIndent}- ${keyword} ${title}${mention}${bid}`);
    addedLines.push({
      line: cursor,
      blockId,
      agent,
      destination: item.destination || "",
      title,
    });
    cursor += 1;
    if (item.detail && String(item.detail).trim()) {
      inserted.push(`${detailIndent}- ${String(item.detail).trim()}`);
      cursor += 1;
    }
  }
  lines.splice(insertAt, 0, ...inserted);
  return { text: lines.join(eol), parentLine, addedLines };
}

export function findActiveWaveForBoard(waves = {}, { path = "", parentBlockId = "", parentTitle = "" } = {}) {
  const candidates = Object.values(waves || {}).filter((w) => {
    if (!w || (path && w.path !== path)) return false;
    if (!["waiting", "running", "error"].includes(w.state)) return false;
    if (parentBlockId && w.parentBlockId && w.parentBlockId === parentBlockId) return true;
    if (parentTitle && w.parentTitle && cleanBoardCardTitle(w.parentTitle) === cleanBoardCardTitle(parentTitle)) return true;
    return false;
  });
  candidates.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  return candidates[0] || null;
}

export function findBoardWaveBanner(waves = {}, { path = "", parentBlockId = "", parentTitle = "" } = {}) {
  const active = findActiveWaveForBoard(waves, { path, parentBlockId, parentTitle });
  if (active) return active;
  const doneCandidates = Object.values(waves || {}).filter((w) => {
    if (!w || w.dismissed || w.state !== "done") return false;
    if (path && w.path !== path) return false;
    if (parentBlockId && w.parentBlockId && w.parentBlockId === parentBlockId) return true;
    if (parentTitle && w.parentTitle && cleanBoardCardTitle(w.parentTitle) === cleanBoardCardTitle(parentTitle)) return true;
    return false;
  });
  doneCandidates.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  return doneCandidates[0] || null;
}
