// Delegation note writeback: session binding, completion results, Answers extraction, and question capture.
import * as J from "../journal/index.js";
import { AGENTS, clamp, dayKeyToday, journalPath, truncate } from "../constants.js";
import { ignoredMarkdownLines } from "../core/outline.js";
import { readJournalLayout } from "../journal/layout.js";
import { isPrivateFrontmatter } from "../core/memory-query-core.js";
import { resolveRegisteredProjectNote } from "../projects/folders.js";
import { hasAgentCapability, usesDeckSessionLink } from "../agent-registry.js";
import { openSession } from "./session-launcher.js";
import { readConversation } from "./conversation.js";
import { updateNote } from "../notes/updates.js";
import { lastQuestionLine, appendQuestionText, makeQuestionId } from "../notes/thread-replies.js";
import { inboxAdd } from "../notes/reply-inbox.js";
import { isAmbientSession, setAmbientSession } from "./staged-queue.js";
import { saveBackgroundAnswer, clearBackgroundPending, backgroundRounds, backgroundQuestion } from "./background-output.js";
import { cleanUserPrompt, isPayloadWrapperPrompt } from "../core/prompt-text.js";
import { blockAt, hasLink, linkLine, markDelegated } from "./payload.js";
import { markScheduledDispatchFailed } from "./scheduled-delegation.js";
import { t } from "../i18n.js";
import { detectEol, normalizeEol, restoreEol, transformPreservingEol } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { buildSessionBtwList } from "../notes/recent-questions.js";

export function recordDeliveredJobMemories(delegator, job) {
  if (!job.contextStats?.memoryIds?.length || job.contextStats.memoryDelivered) return;
  resolveKernelContext(delegator.plugin).memory.dreaming?.recordHits(job.contextStats.memoryIds);
  job.contextStats.memoryDelivered = true;
  delegator.saveJobs();
}

export function handleDelegatorSession(delegator, job, sid) {
  job.sessionId = sid;
  if (job.handoff) delegator.recordDeliveredMemories(job);
  if (job.ambient || isAmbientSession(delegator.settings, job.id)) {
    job.ambient = true;
    setAmbientSession(delegator.settings, [sid, job.id], true);
  }
  if (job.noteDispatch && !job.handoff) {
    const map = (delegator.settings.noteDispatchSessions ||= {});
    map[sid] = Date.now();
    const cutoff = Date.now() - 180 * 86400000;
    for (const [key, at] of Object.entries(map)) if (!(at > cutoff)) delete map[key];
    const keys = Object.keys(map);
    if (keys.length > 2000) for (const key of keys.slice(0, keys.length - 2000)) delete map[key];
    delegator.saveJobs();
  }
  job.state = job.handoff ? "bound" : "running";
  resolveKernelContext(delegator.plugin).delegation.flyFromAgent?.(job);
  delegator.saveJobs();
  if (!job.openedDestination && !job.handoff && job.destination === "desktop") {
    job.openedDestination = true;
    if (job.agent === "dsh") openSession(delegator.plugin, job.agent, sid);
  }
  if (job.linkWritten || job._linkPromise) return;
  job._linkPromise = delegator.writeLink(job, sid)
    .catch((e) => console.error("[agent-deck] writeLink", e))
    .finally(() => { delete job._linkPromise; });
  delegator.refreshUI();
}

async function ensureJournalMirrorForJob(delegator, job) {
  if (!job?.noteDispatch || job.handoff || !job.path || !job.blockId) return false;
  if (delegator.settings?.noteDispatchMirror === false || delegator.settings?.noteDispatchJournal === true) return false;
  if (!job.scheduledAt && delegator.settings?.journalAutoWrite === false) return false;
  const ctx = resolveKernelContext(delegator.plugin);
  const app = ctx.host?.app;
  if (!app?.vault) return false;
  let todayPath = "";
  try { todayPath = journalPath(app, delegator.settings); } catch { todayPath = ""; }
  if (!todayPath || todayPath === job.path) return false;
  const todayFile = app.vault.getAbstractFileByPath(todayPath);
  if (!todayFile || todayFile.extension !== "md") return false;
  let mirrored = false;
  await updateNote(delegator.plugin, todayPath, (text) => {
    let insertAt = -1;
    try { insertAt = readJournalLayout(text)?.sections?.active?.end ?? -1; } catch { insertAt = -1; }
    const res = J.insertMirrorLine(text, { target: job.path, blockId: job.blockId, insertAt });
    if (res.line >= 0) mirrored = true;
    return res.text;
  });
  if (mirrored && !job.mirrored) {
    job.mirrored = true;
    delegator.saveJobs();
  }
  return mirrored;
}

export async function ensureProjectNoteMirrorForJob(delegator, job) {
  if (delegator.settings?.projectNoteAutoLink !== true) return false;
  if (job?.noteDispatch || job?.handoff || !job?.path || !job?.blockId) return false;
  if (!job.scheduledAt && delegator.settings?.journalAutoWrite === false) return false;
  const ctx = resolveKernelContext(delegator.plugin);
  const app = ctx.host?.app;
  if (!app?.vault) return false;
  const dest = resolveRegisteredProjectNote(app, delegator.settings, {
    cwd: job.cwd || "",
    project: job.project || "",
    excludePath: job.path,
  });
  if (!dest) return false;
  let blocked = false;
  let mirrored = false;
  await updateNote(delegator.plugin, dest.path, (text) => {
    if (isPrivateFrontmatter(text)) { blocked = true; return text; }
    const res = J.insertMirrorLine(text, { target: job.path, blockId: job.blockId, sectionHeading: "## AI 会话" });
    if (res.line >= 0) mirrored = true;
    return res.text;
  });
  if (blocked || !mirrored) return false;
  if (!job.mirrored) {
    job.mirrored = true;
    delegator.saveJobs();
  }
  if (job.sessionId) {
    const day = dayKeyToday(delegator.settings);
    const rec = delegator.settings?.autoLogState?.[day]?.[job.sessionId];
    if (rec && rec.projectMirrored !== dest.path) {
      rec.projectMirrored = dest.path;
      if (typeof ctx.tracking?.saveRuntimeState === "function") await ctx.tracking.saveRuntimeState(["autoLogState"]);
      else await ctx.host?.saveSettings?.();
    }
  }
  return true;
}

function jobTarget(job) {
  const originalLine = job.originalLine || job.lineText || "";
  return { blockId: job.blockId || J.blockIdOf(originalLine) || J.blockIdOf(job.lineText || ""), originalLine: job.scheduledAt ? "" : originalLine };
}

function jobLine(lines, job) {
  const { blockId, originalLine } = jobTarget(job);
  return J.uniqueTaskLine(lines, blockId, originalLine);
}

export async function writeDelegationLink(delegator, job, sid) {
  if (!job.scheduledAt && !delegator.C.writeLink) return;
  const notePath = job.path;
  const existing = jobTarget(job).blockId;
  const blockId = existing || (resolveKernelContext(delegator.plugin).delegation.taskBlockId
    ? await resolveKernelContext(delegator.plugin).delegation.taskBlockId(sid, job.agent, job.name)
    : J.makeBlockId(sid, job.agent, job.name));
  let binding;
  await updateNote(delegator.plugin, notePath, text => {
    const eol = detectEol(text);
    const lines = normalizeEol(text).split("\n");
    const at = jobLine(lines, job);
    if (at < 0) return text;
    const block = blockAt(lines, at);
    if (!block) return text;
    const ignored = ignoredMarkdownLines(lines);
    const prior = lines.find((line, i) => {
      if (i <= at || i > block.end || ignored.has(i)) return false;
      const parsed = J.parseLink(line);
      return parsed?.sid === sid && parsed.agent === job.agent && J.markOwner(lines, i) === at;
    });
    if (prior) {
      const ensured = J.ensureBlockId(lines[at], blockId);
      lines[at] = ensured.line;
      binding = { blockId: ensured.blockId, line: at, lineText: ensured.line };
      return lines.join(eol);
    }
    const indent = (lines[block.start].match(/^[ \t]*/) || [""])[0] + "\t";
    let link = linkLine(indent, job.agent, job.name, sid);
    if (usesDeckSessionLink(job.agent, { transport: job.transport, app: job.app })) {
      link = link.replace(/\]\([^)]+\)/, `](${J.deckSessionUrl(job.agent, sid)})`);
    }
    lines.splice(block.start + 1, 0, link);
    if (job.scheduledAt || delegator.C.markStatus) lines[block.start] = markDelegated(lines[block.start]);
    const ensured = J.ensureBlockId(lines[block.start], blockId);
    lines[block.start] = ensured.line;
    binding = { blockId: ensured.blockId, line: at, lineText: ensured.line, linkLineText: link };
    return lines.join(eol);
  });
  if (!binding) {
    resolveKernelContext(delegator.plugin).host.notice?.(t("无法唯一定位原任务，已暂停写回，请重新绑定会话"));
    return;
  }
  Object.assign(job, binding, { linkWritten: true });
  resolveKernelContext(delegator.plugin).delegation.markBound?.(
    sid,
    job.blockId || "",
    job.name ? J.workKey(job.name) : "",
    job.noteDispatch && !job.handoff ? { noteDispatch: true } : null,
  );
  delegator.saveJobs();
  await ensureJournalMirrorForJob(delegator, job).catch((e) => console.debug("[agent-deck] mirror journal skipped", e?.message || e));
  await ensureProjectNoteMirrorForJob(delegator, job).catch((e) => console.debug("[agent-deck] mirror project note skipped", e?.message || e));
}

export async function handleDelegatorDone(delegator, job) {
  delegator.recordDeliveredMemories(job);
  try { if (job._linkPromise) await job._linkPromise; } catch { /* link failed */ }
  delegator.refreshUI();
  const agent = AGENTS[job.agent];
  resolveKernelContext(delegator.plugin).host.notice(t("✅ {agent} 做完了一轮：{name}", { agent: agent ? agent.name : job.agent, name: job.name }), 8000);
  if ((job.destination === "desktop" || (!job.destination && delegator.C[job.agent]?.openDesktop === true)) && hasAgentCapability(job.agent, "autoOpenDesktopOnDone") && job.sessionId) {
    openSession(delegator.plugin, job.agent, job.sessionId, job.app);
  }
  if ((job.scheduledAt || delegator.settings.autoWriteResult) && (job.linkWritten || !delegator.C.writeLink) && job.path) {
    try { await delegator.writeResult(job); } catch (e) { console.error("[agent-deck] writeResult", e); }
  }
  await delegator.harness.run("afterResult", { job });
  resolveKernelContext(delegator.plugin).ui.refreshUI();
}

export function handleDelegatorError(delegator, job) {
  delegator.refreshUI();
  delegator.harness.run("onError", { job }).catch(() => {});
  const err = String(job.error || "");
  if (job.agent === "claude" && /not trusted/i.test(err)) {
    resolveKernelContext(delegator.plugin).host.notice(t("Claude Code 不信任这个工作目录：{cwd} 在终端里 cd 到那儿运行一次 claude，接受信任提示；或者在「委派」设置里把工作目录换成一个已经信任的目录。（这次没有真正跑起来，已经把 🔗 和 DELEGATED 撤回）", { cwd: job.cwd }), 16000);
  } else if (job.agent === "claude" && /unknown option|invalid option|unrecognized/i.test(err)) {
    resolveKernelContext(delegator.plugin).host.notice(t("Claude Code 不认识传过去的参数：{error} 把「委派 → 额外参数」清空，或检查 claude --help。", { error: err.slice(0, 300) }), 12000);
  } else {
    resolveKernelContext(delegator.plugin).host.notice(t("⚠️ {agent} 没跑完：{name} {error}", { agent: AGENTS[job.agent]?.name || job.agent, name: job.name, error: err || t("详情见控制台") }), 10000);
  }
  if (job.scheduledAt) {
    Promise.resolve(job._linkPromise).then(() => markScheduledDispatchFailed(delegator.plugin, job.path, job.blockId)).catch((error) => console.error("[agent-deck] scheduled task writeback", error));
  } else if ((job.linkWritten || job._linkPromise) && Date.now() - (job.startedAt || 0) < 12000 && /not trusted|unknown option|invalid option|unrecognized|ENOENT/i.test(err)) {
    Promise.resolve(job._linkPromise).then(() => job.linkWritten && delegator.removeLink(job)).catch(() => {});
  }
  console.error("[agent-deck] delegate failed", job.id, job.error);
}

export async function removeDelegationLink(delegator, job) {
  try {
    await updateNote(delegator.plugin, job.path, text => {
      const eol = detectEol(text);
      const lines = normalizeEol(text).split("\n");
      const at = jobLine(lines, job);
      if (at < 0 || !job.linkLineText) return text;
      const ignored = ignoredMarkdownLines(lines);
      const li = lines.findIndex((l, i) => !ignored.has(i) && l === job.linkLineText && J.markOwner(lines, i) === at);
      if (li < 0) return text;
      lines.splice(li, 1);
      if (lines[at] === job.lineText && job.originalLine && !job.newSession) {
        const block = blockAt(lines, at);
        if (!block || hasLink(lines, block) < 0) lines[at] = job.originalLine;
      }
      return lines.join(eol);
    });
    job.linkWritten = false;
    job.resultWritten = true;
    delegator.saveJobs();
  } catch (e) { console.error("[agent-deck] removeLink", e); }
}

// Resolve against the whole note, but restrict marker removal and cleanup to this subtree.
function syncJobEntry(text, delegator, job, options) {
  const lines = text.split("\n");
  const at = jobLine(lines, job);
  const block = blockAt(lines, at);
  if (!block) return { text, line: -1 };
  let current = block.text;
  if (job.destination === "background") {
    for (const round of options.rounds) current = clearBackgroundPending(current, job, round.n || 1);
  }
  const synced = J.syncSessionEntry(current, {
    ...options, sid: job.sessionId || "", agent: job.agent, ...jobTarget(job), strictBlockId: true,
    keepIds: job.mirrored && job.blockId ? new Set([job.blockId]) : null,
    deferIds: J.collectDeferredCleanupIds({ cfg: delegator.settings }),
  });
  if (synced.line < 0) return { text, line: -1 };
  lines.splice(at, block.end - at + 1, synced.text);
  return { ...synced, text: lines.join("\n"), line: at };
}

export async function writeDelegationBackgroundResult(delegator, job, rounds) {
  const note = await resolveKernelContext(delegator.plugin).host.readNote(job.path);
  const lines = normalizeEol(note).split("\n");
  const block = blockAt(lines, jobLine(lines, job));
  const pending = rounds.filter(round => round.said && !J.hasRecordedTurn(block?.text || "", job.sessionId, round.n || 1));
  if (!pending.length) {
    if (!block) return;
    job.resultWritten = true;
    delegator.saveJobs();
    await delegator.captureQuestion(job, rounds.at(-1)?.said || job.result || "");
    return;
  }
  const offset = Number(job.roundOffset) || 0;
  const localFull = job.conversation?.length
    ? backgroundRounds(job.conversation).map((r) => (offset ? { ...r, n: r.n + offset } : r))
    : [];
  const needsDisk = pending.some((round) => !localFull.some((item) => item.n === (round.n || 1) && item.said));
  const diskFull = needsDisk
    ? backgroundRounds((await readConversation(delegator.plugin, job)) || [])
    : [];
  const prepared = [];
  for (const round of pending) {
    const rn = round.n || 1;
    const original = localFull.find((item) => item.n === rn && item.said)
      || diskFull.find((item) => item.n === rn && item.said);
    const complete = original?.said ? { ...round, ask: original.ask, said: original.said } : round;
    prepared.push({ ...complete, replyText: await saveBackgroundAnswer(delegator.plugin, job, complete) });
  }
  if (resolveKernelContext(delegator.plugin).host._unloaded) return;
  let synced;
  await updateNote(delegator.plugin, job.path, text => {
    if (!job.scheduledAt && delegator.settings.journalAutoWrite === false) return text;
    return transformPreservingEol(text, (norm) => {
      synced = syncJobEntry(norm, delegator, job, { rounds: prepared, granularity: "round", detail: "brief" });
      return synced.text;
    });
  });
  if (synced?.line >= 0) {
    if (synced.blockId) job.blockId = synced.blockId;
    job.resultWritten = true;
    delegator.saveJobs();
  }
  if (synced?.line >= 0) await delegator.captureQuestion(job, prepared.at(-1)?.said || "");
}

/** @param {any} delegator @param {any} job @param {{ rounds?: any[] }} [opts] */
export async function writeDelegationResult(delegator, job, { rounds: scannedRounds } = {}) {
  if ((job.resultWritten && !scannedRounds) || (!job.scheduledAt && delegator.settings.journalAutoWrite === false) || resolveKernelContext(delegator.plugin).host._unloaded || !job.path) return;
  const meta = resolveKernelContext(delegator.plugin).tracking.usage?.meta.get(job.sessionId);
  const raw = job.result || meta?.rounds?.at(-1)?.said || meta?.lastText || job.lastText || "";
  if (!raw && !scannedRounds?.length) return;
  const offset = Number(job.roundOffset) || 0;
  const convRounds = job.conversation?.length
    ? backgroundRounds(job.conversation).map((r) => (offset ? { ...r, n: r.n + offset } : r))
    : [];
  if (job.destination === "background") {
    const rounds = scannedRounds || (
      convRounds.at(-1)?.said && convRounds.length >= (meta?.rounds?.length || 0)
        ? convRounds
        : job.result
          ? [{ n: Math.max(convRounds.length + offset, meta?.rounds?.at(-1)?.n || 1), said: job.result, ask: convRounds.at(-1)?.ask || meta?.rounds?.at(-1)?.ask }]
          : meta?.rounds?.length ? meta.rounds : [{ n: 1 + offset, said: raw }]
    );
    return delegator.writeBackgroundResult(job, rounds);
  }
  const rawRounds = scannedRounds || (convRounds.length > (meta?.rounds?.length || 0) ? convRounds : meta?.rounds?.length ? meta.rounds : [{ n: 1 + offset, at: job.startedAt, ask: "", said: raw }]);
  const promptHead = String(job.prompt || "").trim().slice(0, 60);
  const cleanPromptHead = cleanUserPrompt(job.prompt || "").trim().slice(0, 60);
  const rounds = rawRounds.map((r, idx) => {
    const rn = r?.n || idx + 1;
    if (!r || rn !== 1 || !job.question) return r;
    const askTrim = String(r.ask || "").trim();
    const isWrapper = isPayloadWrapperPrompt(askTrim)
      || (promptHead.length >= 20 && askTrim.startsWith(promptHead))
      || (cleanPromptHead.length >= 6 && askTrim.startsWith(cleanPromptHead));
    if (!isWrapper) return r;
    const cleanAsk = backgroundQuestion(job, r);
    return cleanAsk ? { ...r, ask: cleanAsk } : r;
  });
  let synced;
  await updateNote(delegator.plugin, job.path, text => {
    if ((job.resultWritten && !scannedRounds) || delegator.settings.journalAutoWrite === false) return text;
    return transformPreservingEol(text, (norm) => {
      synced = syncJobEntry(norm, delegator, job, {
        granularity: delegator.settings.autoLogGranularity,
        compact: delegator.settings.autoLogSummaries?.[job.path.split("/").pop().replace(/\.md$/, "")]?.[job.sessionId],
        detail: delegator.settings.autoLogDetail,
        detailHistory: delegator.settings.autoLogDetailHistory,
        said: J.oneSentenceConclusion(raw, clamp(Number(delegator.settings.resultMax) || 120, 40, 2000)),
        rounds,
        sideBtw: job.sessionId ? buildSessionBtwList(delegator.plugin, job.sessionId, { settledOnly: true }) : [],
        taskTodo: job.agent === "claude" && meta ? meta.todo : null,
        codeMax: Number(delegator.settings.conclusionMaxCode) || 90,
        qaMax: Number(delegator.settings.conclusionMaxQA) || 200,
      });
      return synced.text;
    });
  });
  if (synced?.line >= 0) {
    if (synced.blockId) job.blockId = synced.blockId;
    job.resultWritten = true;
    delegator.saveJobs();
  }
  if (synced?.line >= 0) await delegator.captureQuestion(job, raw);
}

export async function captureDelegationQuestion(delegator, job, text) {
  const question = lastQuestionLine(text);
  if (!question || !job?.path) return false;
  let wrote = false;
  try {
    await updateNote(delegator.plugin, job.path, (note) => {
      const eol = detectEol(note);
      const norm = normalizeEol(note);
      const lines = norm.split("\n");
      const blockId = job.blockId || "";
      const start = jobLine(lines, job);
      if (start < 0 || start >= lines.length) return note;
      if (!blockAt(lines, start)) return note;
      const next = appendQuestionText(norm, { atLine: start, question, seed: `${job.path}|${blockId}|${question}` });
      if (next !== norm) { wrote = true; return restoreEol(next, eol); }
      return note;
    });
  } catch (e) {
    console.error("[agent-deck] 写回提问失败", e);
  }
  if (wrote) {
    job.awaitingReply = true;
    job.awaitingReplyRounds = Math.max(
      1,
      resolveKernelContext(delegator.plugin).tracking.usage?.meta?.get?.(job.sessionId)?.rounds?.length
        || (job.conversation || []).filter((m) => m?.role === "assistant" && m.text).length
        || 1,
    );
    delegator.saveJobs();
    const blockId = job.blockId || "";
    const questionId = makeQuestionId(`${job.path}|${blockId}|${question}`);
    const inbox = resolveKernelContext(delegator.plugin).host.settings.replyInbox || [];
    resolveKernelContext(delegator.plugin).host.settings.replyInbox = inboxAdd(inbox, {
      path: job.path, blockId, questionId, question,
      agent: job.agent || "", sid: job.sessionId || "", title: job.name || "",
      ...(job.transport ? { transport: job.transport } : {}),
    });
    await resolveKernelContext(delegator.plugin).host.saveSettings();
    resolveKernelContext(delegator.plugin).delegation.openReplyInbox?.({ focus: false }).catch?.(() => {});
    resolveKernelContext(delegator.plugin).delegation.refreshReplyInbox?.();
    resolveKernelContext(delegator.plugin).host.notice(t("Agent 在等你回答：{text}（侧栏「回复信箱」里回也行）", { text: truncate(question, 46) }), 9000);
  }
  return wrote;
}
