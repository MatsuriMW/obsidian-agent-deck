import { AGENTS, truncate } from "./constants.js";
import { blockAt, owningSessionTask, resolveThreadBlockLine } from "./delegation-payload.js";
import { sameFolder } from "./platform.js";
import { FollowUpModal } from "./ui/modals/dialog.js";
import { updateNote } from "./note-updates.js";
import * as J from "./journal.js";
import {
  QUESTION_RE, parseThread, pendingQuestion, answerSlot, fillAnswer, ensureQuestionId,
  anchorThreadText, makeQuestionId, suggestOptions, latestWrittenAnswer, locateQuestion,
} from "./thread-replies.js";
import { ReplyModal } from "./ui/reply-inbox/reply-modal.js";
import { ReplyInboxView, REPLY_INBOX_TYPE } from "./ui/reply-inbox/reply-inbox-view.js";
import { inboxRemove } from "./reply-inbox.js";
import { writeClipboard } from "./host-bridge.js";
import { t } from "./i18n.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

// ----- 回复协议：❓ → ✍️ 答 → 下一轮 -----
// 光标那一块里的问答。没有 ❓ 就返回 null，不改笔记。
export function threadAt(lines, line) {
  const block = blockAt(lines, line);
  if (!block) return null;
  const parsed = parseThread(lines, block);
  return { block, parsed, question: pendingQuestion(parsed) || parsed.questions.at(-1) || null };
}

// 手写优先：直接补一行空的 `✍️ 答：`，把光标放进去，不弹任何东西。
export function insertReplySlot(plugin, editor) {
  const lines = editor.getValue().split(/\r?\n/);
  const targetLine = resolveThreadBlockLine(lines, editor.getCursor().line);
  const info = resolveKernelContext(plugin).delegation.threadAt(lines, targetLine);
  if (!info?.question) return resolveKernelContext(plugin).host.notice(t("这一块里还没有 ❓ 提问"));
  const slot = answerSlot(lines, info.question.line);
  if (!slot) return resolveKernelContext(plugin).host.notice(t("没找到提问那一行"));
  if (slot.exists) {
    editor.setCursor({ line: slot.line, ch: (editor.getLine(slot.line) || "").length });
    return;
  }
  editor.replaceRange(`${slot.indent}- ✍️ 答：\n`, { line: slot.line, ch: 0 });
  editor.setCursor({ line: slot.line, ch: (slot.indent + "- ✍️ 答：").length });
  resolveKernelContext(plugin).host.notice(t("写完后可以「回答并继续」，或直接让 Agent 续跑"), 6000);
}

export async function replyToQuestion(plugin, path, editor, { line } = {}) {
  const ctx = resolveKernelContext(plugin);
  const sourceView = ctx.host.sourceViewForPath(path);
  const ed = sourceView?.editor || null;
  let lines;
  let atLine = Number.isInteger(line) ? line : -1;
  if (atLine < 0) {
    const activeEd = ed || editor;
    if (!activeEd) return ctx.host.notice(t("请先打开这篇笔记"));
    lines = activeEd.getValue().split(/\r?\n/);
    atLine = activeEd.getCursor().line;
  } else {
    const text = ed ? ed.getValue() : await ctx.host.readNote(path);
    lines = text.split(/\r?\n/);
  }
  const owned = owningSessionTask(plugin, path, lines, atLine, { includeRecords: true });
  const targetLine = owned ? owned.line : resolveThreadBlockLine(lines, atLine);
  const info = ctx.delegation.threadAt(lines, targetLine);
  if (!info) return ctx.host.notice(t("把光标放在要回复的那一条任务里"));
  const { block } = info;
  const question = (QUESTION_RE.test(lines[atLine] || "") && info.parsed.questions.find((q) => q.line === atLine)) || info.question;
  if (!question) return ctx.host.notice(t("这一块里还没有 ❓ 提问"));
  const sessionsAtBlock = owned ? owned.sessions : ctx.delegation.sessionsAtTask(path, block.start, lines);
  const activeSession = [...sessionsAtBlock].reverse().find((s) => ctx.delegation.canContinueSession(s)) || sessionsAtBlock.at(-1);
  const workspace = ctx.delegation.workspaceLabelFor(activeSession);
  const canContinue = sessionsAtBlock.some((s) => ctx.delegation.canContinueSession(s));
  new ReplyModal(ctx.host.app, {
    question: question.text,
    options: suggestOptions(question.text),
    value: question.answer || "",
    workspace,
    hint: canContinue
      ? t("写进笔记「✍️ 答：」并可直接发回原会话继续（⌘Enter / Ctrl+Enter 发送）")
      : t("只写进笔记里那行「✍️ 答：」，不新开会话"),
    onSubmit: (answer, { continue: keepGoing } = {}) => ctx.delegation.applyReply(path, block.start, { questionText: question.text, answer, continueSession: keepGoing }),
    canContinue,
  }).open();
}

// 老数据兼容：把已经写好的 ❓ / ✍️ 补上块号（幂等，可对有历史问答的笔记跑一遍）。
export async function anchorThread(plugin, path, editor) {
  const lines = editor.getValue().split(/\r?\n/);
  const block = blockAt(lines, editor.getCursor().line);
  if (!block) return resolveKernelContext(plugin).host.notice(t("把光标放在要补块号的那一条任务里"));
  const blockId = J.blockIdOf(lines[block.start]);
  let changed = false;
  await updateNote(plugin, path, (text) => {
    const next = anchorThreadText(text, { blockId, atLine: block.start, seedPrefix: path });
    changed = next !== text;
    return next;
  });
  resolveKernelContext(plugin).host.notice(changed ? t("已给这一块里的问答补上块号") : t("这一块的问答都有块号了"), 6000);
}

// 回复信箱：侧栏里的非模态列表。
// 第一次出现时把侧栏亮出来（否则用户看不见），但**键盘焦点还给原来那个元素**；
// 已经在侧栏里就不再 reveal，免得反复把你的侧栏标签抢回去。
export async function openReplyInbox(plugin, { focus = false } = {}) {
  const ws = resolveKernelContext(plugin).host.app.workspace;
  const existing = ws.getLeavesOfType(REPLY_INBOX_TYPE)[0];
  const leaf = existing || ws.getRightLeaf(false) || ws.getLeaf?.("tab") || ws.getLeaf?.(false);
  if (!leaf) return;
  const previous = typeof document !== "undefined" ? document.activeElement : null;
  if (!existing) await leaf.setViewState({ type: REPLY_INBOX_TYPE, active: false });
  if (!existing || focus) resolveKernelContext(plugin).host.app.workspace.revealLeaf(leaf);
  if (!focus && previous && typeof document !== "undefined" && previous !== document.activeElement) {
    try { previous.focus?.(); } catch { /* 焦点元素没了就算了，别强抢 */ }
  }
  const view = leaf.view;
  if (view instanceof ReplyInboxView) {
    resolveKernelContext(plugin).ui.replyInboxView = view;
    await view.render({ force: true });
  }
  return view;
}

export function refreshReplyInbox(plugin) {
  const view = resolveKernelContext(plugin).host.app.workspace.getLeavesOfType(REPLY_INBOX_TYPE)[0]?.view;
  if (view instanceof ReplyInboxView) { resolveKernelContext(plugin).ui.replyInboxView = view; view.render?.(); }
}

// 信箱里点「原文」：定位到那一行（这时抢焦点是用户自己点的，没问题）。
export async function openReplySource(plugin, item) {
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(item.path);
  if (!file) return resolveKernelContext(plugin).host.notice(t("这篇笔记不在了"));
  await resolveKernelContext(plugin).host.app.workspace.openLinkText(item.path, "", false);
  const lines = (await resolveKernelContext(plugin).host.readNote(item.path)).split(/\r?\n/);
  let at = item.blockId ? lines.findIndex((l) => J.blockIdOf(l) === item.blockId) : -1;
  if (at < 0) at = locateQuestion(lines, { blockId: item.blockId, questionId: item.questionId, questionText: item.question });
  if (at < 0) return;
  const sourceView = resolveKernelContext(plugin).host.sourceViewForPath(item.path);
  if (sourceView?.editor) {
    sourceView.editor.setCursor({ line: at, ch: (sourceView.editor.getLine(at) || "").length });
    sourceView.editor.scrollIntoView({ from: { line: at, ch: 0 }, to: { line: at, ch: 0 } }, true);
  } else {
    resolveKernelContext(plugin).host.viewForPath(item.path)?.setEphemeralState?.({ line: at, focus: true });
  }
}

// 信箱里提交回答：和笔记里写 ✍️ 答 走同一条路。
export async function submitInboxReply(plugin, item, answer, { continueSession = false } = {}) {
  const ctx = resolveKernelContext(plugin);
  const lines = (await ctx.host.readNote(item.path).catch(() => "")).split(/\r?\n/);
  let at = item.blockId ? lines.findIndex((l) => J.blockIdOf(l) === item.blockId) : -1;
  if (at < 0) {
    const qLine = locateQuestion(lines, { blockId: item.blockId, questionId: item.questionId, questionText: item.question });
    if (qLine >= 0) at = resolveThreadBlockLine(lines, qLine);
  }
  if (at < 0) {
    ctx.host.settings.replyInbox = inboxRemove(ctx.host.settings.replyInbox || [], item);
    await ctx.host.saveSettings();
    ctx.delegation.refreshReplyInbox();
    return ctx.host.notice(t("找不到这一条任务了（可能已经答过或删了）"));
  }
  await ctx.delegation.applyReply(item.path, at, {
    questionText: item.question,
    questionId: item.questionId || "",
    answer,
    continueSession,
  });
  ctx.host.settings.replyInbox = inboxRemove(ctx.host.settings.replyInbox || [], item);
  await ctx.host.saveSettings();
  ctx.delegation.refreshReplyInbox();
}

// 复制 `[[笔记#^ad-q-…]]`：别的笔记、会话、Linear 里都能直接指到这一问。
export async function copyQuestionRef(plugin, path, thread) {
  const lines = (await resolveKernelContext(plugin).host.readNote(path)).split(/\r?\n/);
  const blockId = J.blockIdOf(lines[thread.block.start] || "");
  const seed = `${path}|${blockId}|${thread.question.text}`;
  const id = thread.question.id || makeQuestionId(seed);
  if (!thread.question.id) await updateNote(plugin, path, (text) => ensureQuestionId(text, { blockId, questionText: thread.question.text, seed }));
  const link = `[[${path.replace(/\.md$/, "")}#^${id}]]`;
  writeClipboard(link, { app: resolveKernelContext(plugin).host.app });
  resolveKernelContext(plugin).host.notice(t("已复制块引用：{link}", { link }), 6000);
}

// 写回答（幂等）+ 可选续聊同一会话。抽成方法，方便真机验证直接调用。
export async function applyReply(plugin, path, atLine, { questionText = "", questionId: explicitQuestionId = "", answer = "", continueSession = false } = {}) {
  if (!String(answer || "").trim()) return false;
  const before = await resolveKernelContext(plugin).host.readNote(path);
  const lines = before.split(/\r?\n/);
  const taskLine = resolveThreadBlockLine(lines, atLine);
  const block = blockAt(lines, taskLine);
  const blockId = block ? J.blockIdOf(lines[block.start]) : "";
  const seed = `${path}|${blockId}|${questionText}`;
  const questionId = explicitQuestionId || makeQuestionId(seed);
  // 先给 ❓ 补上 `^ad-q-…`，回答行拿到稳定的 `^ad-a-…`：双链能指过来，定位也不靠正文。
  await updateNote(plugin, path, (text) => ensureQuestionId(text, { blockId, questionId, questionText, seed }));
  let changed = false;
  await updateNote(plugin, path, (text) => {
    const next = fillAnswer(text, { questionText, answer, blockId, questionId });
    changed = next !== text;
    return next;
  });
  if (Array.isArray(resolveKernelContext(plugin).host.settings?.replyInbox) && resolveKernelContext(plugin).host.settings.replyInbox.length) {
    const beforeInbox = resolveKernelContext(plugin).host.settings.replyInbox.length;
    resolveKernelContext(plugin).host.settings.replyInbox = inboxRemove(resolveKernelContext(plugin).host.settings.replyInbox, {
      path,
      blockId,
      questionId,
      question: questionText,
    });
    if (resolveKernelContext(plugin).host.settings.replyInbox.length !== beforeInbox) {
      await resolveKernelContext(plugin).host.saveSettings();
      resolveKernelContext(plugin).delegation.refreshReplyInbox();
    }
  }
  resolveKernelContext(plugin).host.notice(changed ? t("已写回回答：{answer}", { answer: truncate(answer, 40) }) : t("回答已经是这样了，没有改动"), changed ? 6000 : 5000);
  if (continueSession) await resolveKernelContext(plugin).delegation.continueAfterReply(path, block ? block.start : taskLine, answer);
  return changed;
}

// 续聊：回答当成下一轮的追问发给原来那个会话，不新开。
export async function continueAfterReply(plugin, path, atLine, answer, { hasQuestion = true } = {}) {
  const ctx = resolveKernelContext(plugin);
  const sourceView = ctx.host.sourceViewForPath(path);
  const text = sourceView?.editor ? sourceView.editor.getValue() : await ctx.host.readNote(path);
  const lines = text.split(/\r?\n/);
  const owned = owningSessionTask(plugin, path, lines, atLine, { includeRecords: true });
  const targetLine = owned ? owned.line : resolveThreadBlockLine(lines, atLine);
  const block = owned?.block || blockAt(lines, targetLine);
  const sessions = owned ? owned.sessions : ctx.delegation.sessionsAtTask(path, targetLine, lines);
  const session = [...sessions].reverse().find((s) => ctx.delegation.canContinueSession(s)) || sessions.at(-1);
  if (!session) return ctx.host.notice(t("这一块还没绑定会话；回答已写进笔记"), 6000);
  const blockId = block ? J.blockIdOf(lines[block.start]) : "";
  try {
    const prompt = hasQuestion
      ? `${t("我对上一问的回答：{answer}", { answer })}\n${t("请按这个继续，不用再问同一件事。")}`
      : String(answer || "").trim();
    await ctx.delegation.delegator.continueSession({
      ...session,
      path,
      ...(blockId ? { blockId } : {}),
      ...(session.destination ? {} : { destination: "background" }),
    }, prompt);
  } catch (e) {
    ctx.host.notice(t("续聊没发出去：{error}（回答已写进笔记，可以重试）", { error: String(e.message || e) }), 8000);
  }
}

// 原地手写完 `✍️ 答` 之后直接发给会话继续，不用重开 ReplyModal。
export async function submitWrittenReply(plugin, path, editor, { line } = {}) {
  const ctx = resolveKernelContext(plugin);
  const sourceView = ctx.host.sourceViewForPath(path);
  const ed = sourceView?.editor || null;
  let lines;
  let atLine = Number.isInteger(line) ? line : -1;
  if (atLine < 0) {
    const activeEd = ed || editor;
    if (!activeEd) return ctx.host.notice(t("请先打开这篇笔记"));
    lines = activeEd.getValue().split(/\r?\n/);
    atLine = activeEd.getCursor().line;
  } else {
    const text = ed ? ed.getValue() : await ctx.host.readNote(path);
    lines = text.split(/\r?\n/);
  }
  const owned = owningSessionTask(plugin, path, lines, atLine, { includeRecords: true });
  const targetLine = owned ? owned.line : resolveThreadBlockLine(lines, atLine);
  const block = owned?.block || blockAt(lines, targetLine);
  if (!block) return ctx.host.notice(t("把光标放在要续聊的那一条任务里"));
  const written = latestWrittenAnswer(lines, block);
  if (!written) return ctx.host.notice(t("这一块里还没有写好的「✍️ 答」"));
  const sessions = owned ? owned.sessions : ctx.delegation.sessionsAtTask(path, block.start, lines);
  if (!sessions.length) return ctx.host.notice(t("这一块还没绑定会话"));
  if (!sessions.some((s) => ctx.delegation.canContinueSession(s))) {
    return ctx.host.notice(t("当前绑定的会话不支持在 Obsidian 内续聊，请在原客户端继续"));
  }
  const blockId = J.blockIdOf(lines[block.start]);
  if (written.question?.id || blockId) {
    const before = (ctx.host.settings.replyInbox || []).length;
    const qid = written.question?.id || "";
    const qtext = written.question?.text || "";
    ctx.host.settings.replyInbox = inboxRemove(ctx.host.settings.replyInbox || [], {
      path,
      blockId,
      questionId: qid,
      question: qtext,
    });
    if (ctx.host.settings.replyInbox.length !== before) {
      await ctx.host.saveSettings();
      ctx.delegation.refreshReplyInbox();
    }
  }
  await ctx.delegation.continueAfterReply(path, block.start, written.answer, { hasQuestion: Boolean(written.question) });
}

export function workspaceLabelFor(plugin, session) {
  if (!session) return "";
  const job = Object.values(resolveKernelContext(plugin).delegation.jobs || {}).find((j) => j.sessionId && (j.sessionId === session.sid || j.sessionId === session.sessionId));
  const rawCwd = String(job?.cwd || session.cwd || "").trim();
  if (!rawCwd) return "";
  if (resolveKernelContext(plugin).host.vaultPath && sameFolder(rawCwd, resolveKernelContext(plugin).host.vaultPath)) return t("库根目录");
  const proj = job?.project || resolveKernelContext(plugin).tracking.usage?.meta?.get?.(session.sid || session.sessionId)?.proj || "";
  return proj ? `${proj} · ${rawCwd}` : rawCwd;
}

export function openFollowUp(plugin, session, { path = "", line: _line = -1, blockId = "", title = "", initialPrompt = "" } = {}) {
  new FollowUpModal(resolveKernelContext(plugin).host.app, {
    session,
    title,
    workspace: resolveKernelContext(plugin).delegation.workspaceLabelFor(session),
    initialPrompt,
    onSubmit: async (prompt) => {
      const target = {
        ...session,
        ...(path ? { path } : {}),
        ...(blockId ? { blockId } : {}),
        ...(session.destination ? {} : { destination: "background" }),
      };
      await resolveKernelContext(plugin).delegation.delegator.continueSession(target, prompt);
      resolveKernelContext(plugin).host.notice(t("已发送追问到 {agent}", { agent: AGENTS[session.agent]?.name || session.agent }), 4000);
    },
  }).open();
}
