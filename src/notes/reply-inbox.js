// 回复信箱的纯逻辑：谁还没答、怎么去重、怎么排序、怎么核对。
// 存的是"注册表"（settings.replyInbox），渲染前回笔记核对一遍，旧条目不会永久赖着。
import { truncate } from "../constants.js";
import { blockIdOf } from "../journal/index.js";
import { cleanUserPrompt } from "../core/prompt-text.js";
import { parseThread, pendingQuestion } from "./thread-replies.js";

const ROUND_PREFIX_RE = /^(?:第\s*\d+\s*轮|Round\s+\d+)[：:]\s*/i;
const TASK_PREFIX_RE = /^任务[：:]\s*/;

export function cleanInboxTitle(raw = "", maxLen = 60) {
  const pre = String(raw || "").replace(ROUND_PREFIX_RE, "").replace(TASK_PREFIX_RE, "");
  const cleaned = cleanUserPrompt(pre)
    .replace(ROUND_PREFIX_RE, "")
    .replace(TASK_PREFIX_RE, "")
    .split(/\r?\n/)[0]
    .trim();
  return maxLen > 0 ? truncate(cleaned, maxLen) : cleaned;
}

export function resolveInboxSession(item, { jobs = {}, taskBindings = {} } = {}) {
  if (!item || item.sid) return item;
  const blockId = item.blockId || "";
  if (!blockId) return item;
  const job = Object.values(jobs || {}).find(
    (j) => j && j.path === item.path && j.blockId === blockId && j.sessionId && (!item.agent || j.agent === item.agent),
  );
  if (job) {
    return {
      ...item,
      sid: job.sessionId,
      ...(job.transport && !item.transport ? { transport: job.transport } : {}),
    };
  }
  const binding = Object.values(taskBindings || {}).find(
    (b) => b && b.path === item.path && b.blockId === blockId && b.sid,
  );
  if (binding) return { ...item, sid: binding.sid };
  return item;
}

export const inboxKey = (item = {}) => `${item.path || ""}#${item.questionId || item.question || ""}`;

export function inboxAdd(list = [], item = {}) {
  if (!item?.path || !item?.question) return list || [];
  const key = inboxKey(item);
  const rest = (list || []).filter((x) => inboxKey(x) !== key);
  const nextItem = {
    ...item,
    ...(typeof item.title === "string" ? { title: cleanInboxTitle(item.title) } : {}),
    at: Number(item.at) || Date.now(),
  };
  return [nextItem, ...rest];
}

export function inboxRemove(list = [], item = {}) {
  const targetKey = inboxKey(item);
  const matchPath = item?.path || "";
  const matchBlock = item?.blockId || "";
  const matchQ = item?.question || "";
  return (list || []).filter((x) => {
    if (inboxKey(x) === targetKey) return false;
    if (matchPath && matchBlock && matchQ && x.path === matchPath && x.blockId === matchBlock && x.question === matchQ) return false;
    return true;
  });
}

// 新的在前；有主线/辅助判定时，主线永远排在辅助前面。
export const inboxSorted = (list = [], { isAmbient = null } = {}) => [...(list || [])].sort((a, b) => {
  if (typeof isAmbient === "function") {
    const diff = (isAmbient(a) ? 1 : 0) - (isAmbient(b) ? 1 : 0);
    if (diff) return diff;
  }
  return (Number(b.at) || 0) - (Number(a.at) || 0);
});

const widthOf = (line) => ((/^[ \t]*/.exec(line) || [""])[0]).replace(/\t/g, "    ").length;

// 块的范围：从锚点行到下一个同级列表项之前。
function blockRange(lines, blockId) {
  const start = blockId ? lines.findIndex((l) => blockIdOf(l) === blockId) : -1;
  if (start < 0) return null;
  const base = widthOf(lines[start]);
  let end = lines.length - 1;
  for (let i = start + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (widthOf(lines[i]) <= base && /^\s*[-*+]\s+/.test(lines[i])) { end = i - 1; break; }
  }
  return { start, end };
}

// 渲染前核对：笔记里这一问是不是还没答（删了 / 改了 / 已答 → 返回 false）。
export function stillPending(noteText = "", item = {}) {
  const lines = String(noteText || "").split(/\r?\n/);
  let range = item.blockId ? blockRange(lines, item.blockId) : null;
  if (!range) range = { start: 0, end: lines.length - 1 };
  const open = pendingQuestion(parseThread(lines, range));
  if (!open) return false;
  if (item.questionId && open.id) return open.id === item.questionId;
  return open.text === String(item.question || "").trim();
}
