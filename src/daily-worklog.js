import { dayKey, fmtClock, journalPath, pad } from "./constants.js";
import { resolveCliModel } from "./delegation-runners.js";
import { isVaultFile, readObsidianTasksStatuses } from "./host-bridge.js";
import { agentText } from "./harness.js";
import * as J from "./journal.js";
import { JOURNAL_PROVIDERS, runJournalModel } from "./llm.js";
import { isPathExcluded, isPrivateFrontmatter } from "./memory-query-core.js";
import { ensureVaultFolder, updateNote } from "./note-updates.js";
import { frontmatterEnd } from "./outline.js";
import { stripTaskMention } from "./task-mentions.js";
import { currentLanguage, t } from "./i18n.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export const WORKLOG_DIR = "Agent Deck/工作日志";
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const CLOCK_PREFIX = /^(?:[ABC][ \t]+)?(\d{1,2}):([0-5]\d)(?:\s*[-–—~～]\s*(\d{1,2}):([0-5]\d))?\s+/;
const CONCLUSION_ROUND = /^\s*[-*+]\s+(?:💬\s+)?(?:第(\d+)轮|Round\s+(\d+))[：:]/;
const running = new WeakMap();

const isoDay = (day) => day.split(/\D+/).join("-");

function stripWorklogIds(text) {
  return text.replace(/\[\[#\\?\^[a-z0-9-]+(?:\|([^\]\n]+))?\]\]/gi, "$1")
    .replace(/#\\?\^[a-z0-9-]+|(?<![a-z0-9])\\?\^[a-z0-9-]+/gi, "");
}

function worklogText(text) {
  return stripWorklogIds(agentText(text)).replace(/[ \t]{2,}/g, " ").trim();
}

export function worklogProviders() {
  return Object.values(JOURNAL_PROVIDERS).filter((provider) => provider.binName);
}

// 打开的是哪一天的日记就生成哪一天；只认按当前 journalFormat 能还原出同路径的文件，
// 普通笔记不会被误当成日记。
export function worklogDayFromFile(app, cfg, file) {
  if (!file) return "";
  const match = /(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(String(file.basename || file.name || ""));
  if (!match) return "";
  const day = `${match[1]}_${pad(Number(match[2]))}_${pad(Number(match[3]))}`;
  return journalPath(app, cfg, day) === file.path ? day : "";
}

export function collectWorklog(text, { taskStatuses, jobs = [], trigger = "@", dayStartHour = 0 } = {}) {
  const lines = text.split(/\r?\n/);
  const fenced = J.fencedLines(lines);
  const owners = J.ownersOf(lines);
  const byBlock = new Map(jobs.filter((job) => job.blockId && Number(job.startedAt) > 0).map(job => [job.blockId, job]));
  const details = new Map();
  const rows = [];
  const bodyStart = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
  let closing = "";
  for (let at = bodyStart; at < lines.length; at++) {
    if (fenced.has(at)) continue;
    const line = lines[at];
    const hidden = closing;
    for (const [marker] of line.matchAll(/<!--|-->|%%/g)) {
      if (closing) {
        if (marker === closing) closing = "";
      } else if (marker === "<!--" || marker === "%%") closing = marker === "<!--" ? "-->" : "%%";
    }
    if (hidden) continue;
    const parent = owners[at];
    const conclusion = J.extractConclusionBody(line);
    if (conclusion && parent >= 0) {
      const match = CONCLUSION_ROUND.exec(line);
      const round = Number(match?.[1] || match?.[2] || 0);
      const body = worklogText(conclusion);
      const list = details.get(parent) || [];
      // 一条任务可能聊了很多轮：按轮次把结论都留下，别只取最后一轮。
      if (body && !list.some((item) => item.round === round && item.body === body)) {
        list.push({ round, at, body });
        details.set(parent, list);
      }
    }
    if (!J.LIST_RE.test(line) || J.RECORD_LINE_RE.test(line)) continue;
    const kw = J.kwLine(line, taskStatuses);
    const part = J.splitTask(line);
    if (!kw || !part || (part.cb && !kw.kw)) continue;
    let body = part.title;
    const manual = CLOCK_PREFIX.exec(body);
    if (manual) body = body.slice(manual[0].length);
    const stamp = /\*\*(\d{1,2}):([0-5]\d)\*\*/.exec(part.prefix);
    const clock = J.clockSpanFromLines(lines, at);
    const job = byBlock.get(part.blockId);
    const from = clock?.start || (job ? fmtClock(job.startedAt) : "") || part.since
      || (manual ? pad(Number(manual[1])) + ":" + manual[2] : "") || (stamp ? pad(Number(stamp[1])) + ":" + stamp[2] : "");
    const to = clock?.end || (job?.endedAt ? fmtClock(job.endedAt) : "") || part.until
      || (manual?.[3] ? pad(Number(manual[3])) + ":" + manual[4] : "");
    if (!kw.kw && !TIME.test(from)) continue;
    const title = worklogText(stripTaskMention(body, trigger)).replace(/^🤖\s*/, "").trim();
    if (!title) continue;
    const hour = Number(from?.slice(0, 2));
    const minute = Number(from?.slice(3));
    const rank = TIME.test(from) ? hour * 60 + minute + (hour < dayStartHour ? 1440 : 0) : Infinity;
    rows.push({ title, at,
      time: Number.isFinite(rank) ? from + (TIME.test(to) && to !== from ? "–" + to : "") : "",
      rank, status: kw.kw });
  }
  return rows.sort((a, b) => a.rank - b.rank || a.at - b.at).map(({ at, ...row }) => ({
    ...row,
    outcome: (details.get(at) || [])
      .slice()
      .sort((a, b) => a.round - b.round || a.at - b.at)
      .map((item) => item.body)
      .join("\n"),
  }));
}

const HAND_HEADING = /^##[ \t]*手写补充[ \t]*$/m;

// 报告正文每次都整段重写；只有用户自己加的「## 手写补充」小节原样保留。
export function composeWorklog(existing, head, article) {
  const text = String(existing || "");
  const match = HAND_HEADING.exec(text);
  const hand = match ? text.slice(match.index).trimEnd() : "";
  const body = String(article || "").replace(/<!--[\s\S]*?-->/g, "").trim();
  return `${head}${body}${hand ? "\n\n" + hand : ""}\n`;
}

// 工作日志的整理指令：默认按界面语言选中英两版，用户可在设置里整段替换。
// 工作记录 JSON 由程序在末尾追加，用户不必也不该拼数据。
const WORKLOG_ARTICLE_ZH = [
  "把下面的工作记录写成一篇连贯的中文短文：按时间先后讲清今天做了什么、结果如何。",
  "只用记录里的事实，不要补时间、状态、结果或评价；只记了任务名称的就只写做了什么。",
  "按当天记录的多少分段：内容少写成一段，内容多就按时间阶段分成 2–4 个自然段，段落间空一行，每段 3–5 句。",
  "用连续的句子成文，不要列表、小标题、加粗、链接或任何注释标记，直接给正文。",
];
const WORKLOG_ARTICLE_EN = [
  "Write the given work records as one coherent short article in English: what was done today and how it turned out, in time order.",
  "Use only the recorded facts; do not invent times, statuses, outcomes or opinions. When only a task name is recorded, describe just the task.",
  "Split by the volume of the day: one paragraph when there is little, 2–4 paragraphs grouped by time phase when there is more, separated by a blank line, 3–5 sentences each.",
  "Write flowing sentences: no lists, headings, bold, links or comment markers. Return the body only.",
];

export function worklogInstruction(cfg = {}) {
  const custom = String(cfg.worklogPrompt || "").trim();
  if (custom) return custom;
  return (currentLanguage() === "en" ? WORKLOG_ARTICLE_EN : WORKLOG_ARTICLE_ZH).join("\n");
}

async function writeArticle(plugin, rows, provider, cfg, runModel) {
  const entries = rows.map(({ title, time, status, outcome }) => ({ task: title, time, status, outcome }));
  const prompt = [worklogInstruction(cfg), JSON.stringify(entries)].join("\n");
  const model = resolveCliModel(plugin, provider.delegateKey, cfg.delegate?.[provider.delegateKey]?.model);
  const modelCfg = { ...cfg, autoLogProvider: provider.id, autoLogFailover: false, autoLogPath: "",
    autoLogModel: model };
  const answer = await runModel(prompt, modelCfg);
  const body = String(answer || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\x60\x60\x60[\w-]*\s*/i, "")
    .replace(/\s*\x60\x60\x60$/i, "")
    .trim();
  if (!body) throw new Error(t("日报 Agent 没有返回正文"));
  return body;
}

async function generateWorklog(plugin, day, path, runModel) {
  const { host, delegation } = resolveKernelContext(plugin);
  const cfg = host.settings;
  const vault = host.app.vault;
  const source = journalPath(host.app, cfg, day);
  const report = vault.getAbstractFileByPath(path);
  if (!isVaultFile(vault.getAbstractFileByPath(source))) throw new Error(t("找不到该日日记，无法生成工作日志"));
  const raw = await host.readNote(source);
  const existing = isVaultFile(report) ? await host.readNote(path) : "";
  if (isPathExcluded(source, cfg.delegate?.excludedDirs) || isPrivateFrontmatter(raw) || isPrivateFrontmatter(existing)) {
    throw new Error(t("工作日志跳过私密或已排除的笔记"));
  }
  const provider = worklogProviders().find(item => item.id === cfg.dailyWorklog?.provider);
  if (!provider) throw new Error(t("请先选择工作日志 Agent"));
  const date = isoDay(day);
  const jobs = Object.values(delegation.jobs || {}).filter(job => job.path === source && job.startedAt && dayKey(job.startedAt, cfg) === day);
  const taskStatuses = await readObsidianTasksStatuses(host.app);
  const rows = collectWorklog(raw, { taskStatuses, jobs, trigger: cfg.delegate?.mentionTrigger, dayStartHour: cfg.dayCutoff });
  const article = rows.length ? await writeArticle(plugin, rows, provider, cfg, runModel) : t("今天没有可整理的任务记录");
  if (host._unloaded) return null;
  const head = "---\ngenerated_by: agent-deck\n---\n\n# " + t("工作日志") + " " + date + "\n\n[[" + source.replace(/\.md$/, "") + "]]\n\n";
  const apply = (current) => isPrivateFrontmatter(current) ? current : composeWorklog(current, head, article);
  if (!isVaultFile(vault.getAbstractFileByPath(path))) {
    await ensureVaultFolder(host.app, WORKLOG_DIR);
    if (!vault.getAbstractFileByPath(path)) {
      try { return await vault.create(path, apply(head)); }
      catch (error) { if (!isVaultFile(vault.getAbstractFileByPath(path))) throw error; }
    }
  }
  await updateNote(plugin, path, apply);
  return vault.getAbstractFileByPath(path);
}

export function updateDailyWorklog(plugin, { now = Date.now(), day = "", runModel = runJournalModel } = {}) {
  const { host } = resolveKernelContext(plugin);
  const target = day || dayKey(now, host.settings);
  const path = WORKLOG_DIR + "/" + isoDay(target) + ".md";
  let pending = running.get(plugin);
  if (!pending) running.set(plugin, pending = new Map());
  if (!pending.has(target)) {
    const run = generateWorklog(plugin, target, path, runModel).finally(() => pending.delete(target));
    pending.set(target, run);
  }
  return pending.get(target);
}
