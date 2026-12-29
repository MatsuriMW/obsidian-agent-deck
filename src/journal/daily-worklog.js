import { resolveDataPaths } from "../data-paths.js";
import { dayKey, dayKeyToday, detectJournalFormat, formatDate, fmtClock, journalPath, pad } from "../constants.js";
import { resolveCliModel } from "../delegation/runners.js";
import { isVaultFile, readObsidianTasksStatuses } from "../host/host-bridge.js";
import { guardWinReservedFilename, stripControlChars } from "../infra/platform.js";
import { agentText } from "../delegation/harness.js";
import * as J from "./index.js";
import { JOURNAL_PROVIDERS, runJournalModel } from "../llm.js";
import { isPathExcluded, isPrivateFrontmatter } from "../core/memory-query-core.js";
import { ensureVaultFolder, updateNote } from "../notes/updates.js";
import { frontmatterEnd, ignoredMarkdownLines } from "../core/outline.js";
import { stripTaskMention } from "../delegation/task-mentions.js";
import { currentLanguage, t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { withEffectiveDayCutoff } from "./spiral-compat.js";

export const worklogDir = settings => resolveDataPaths(settings).worklogDir;
const WORKLOG_KINDS = ["daily", "weekly", "monthly"];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const CLOCK_PREFIX = /^(?:[ABC][ \t]+)?(\d{1,2}):([0-5]\d)(?:\s*[-–—~～]\s*(\d{1,2}):([0-5]\d))?\s+/;
const CONCLUSION_ROUND = /^\s*[-*+]\s+(?:💬\s+)?(?:第(\d+)轮|Round\s+(\d+))[：:]/;
const running = new WeakMap();

const parseDayParts = (day) => String(day || "").split(/\D+/).map(Number);
const makeDayKey = (y, m, d) => `${y}_${pad(m)}_${pad(d)}`;

function userJournalBaseFormat(app, cfg = {}) {
  const raw = (cfg.journalFormat || "").trim() || detectJournalFormat(app, cfg).format || "YYYY_MM_DD";
  const parts = raw.split("/").filter(Boolean);
  return parts[parts.length - 1] || "YYYY_MM_DD";
}

function periodicFormat(app, kind) {
  try {
    const conf = app?.plugins?.plugins?.["periodic-notes"]?.settings?.[kind];
    if (!conf?.enabled || !conf?.format) return "";
    const parts = String(conf.format).trim().split("/").filter(Boolean);
    return parts[parts.length - 1] || "";
  } catch {
    return "";
  }
}

export function isoWeekInfo(day) {
  const [y, m, d] = parseDayParts(day);
  const date = new Date(y, m - 1, d);
  const dow = (date.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const monday = new Date(y, m - 1, d - dow);
  const thursday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3);
  const isoYear = thursday.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Dow = (jan4.getDay() + 6) % 7;
  const week1Mon = new Date(isoYear, 0, 4 - jan4Dow);
  const week = Math.floor(Math.round((monday - week1Mon) / 86400000) / 7) + 1;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    days.push(makeDayKey(cur.getFullYear(), cur.getMonth() + 1, cur.getDate()));
  }
  return { year: isoYear, week, days, monday: days[0], sunday: days[6] };
}

function monthDays(year, month) {
  const count = new Date(year, month, 0).getDate();
  const days = [];
  for (let d = 1; d <= count; d++) days.push(makeDayKey(year, month, d));
  return days;
}

function formatWeeklyWithPattern(pattern, { year, week }) {
  return pattern.replace(/\[[^\]]*\]|gggg|YYYY|gg|YY|WW|ww|W|w/g, (tok) => {
    if (tok[0] === "[") return tok.slice(1, -1);
    if (tok === "gggg" || tok === "YYYY") return String(year);
    if (tok === "gg" || tok === "YY") return String(year).slice(2);
    if (tok === "WW" || tok === "ww") return pad(week);
    return String(week);
  });
}

function sanitizeWorklogFilename(name) {
  const clean = stripControlChars(name, "-")
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/[. ]+$/, "")
    .trim();
  return guardWinReservedFilename(clean);
}

// 按用户自己的日记命名格式生成对应的日报 / 周报 / 月报文件名（不含 .md）。
export function worklogLabel(app, cfg = {}, { kind = "daily", day = "", year = 0, month = 0 } = {}) {
  const baseFmt = userJournalBaseFormat(app, cfg);
  if (kind === "weekly") {
    const info = isoWeekInfo(day || dayKeyToday(cfg));
    const pFmt = periodicFormat(app, "weekly");
    if (pFmt) return sanitizeWorklogFilename(formatWeeklyWithPattern(pFmt, info));
    if (baseFmt.includes("年")) return `${info.year}年第${pad(info.week)}周`;
    if (baseFmt.includes("_")) return `${info.year}_W${pad(info.week)}`;
    if (baseFmt.includes(".")) return `${info.year}.W${pad(info.week)}`;
    if (baseFmt.includes("-")) return `${info.year}-W${pad(info.week)}`;
    return `${info.year}W${pad(info.week)}`;
  }
  if (kind === "monthly") {
    const [dy, dm] = parseDayParts(day || dayKeyToday(cfg));
    const y = Number(year) || dy;
    const m = Number(month) || dm;
    const pFmt = periodicFormat(app, "monthly");
    if (pFmt) return sanitizeWorklogFilename(formatDate(new Date(y, m - 1, 1), pFmt));
    if (baseFmt.includes("年")) return `${y}年${pad(m)}月`;
    if (baseFmt.includes("_")) return `${y}_${pad(m)}`;
    if (baseFmt.includes(".")) return `${y}.${pad(m)}`;
    if (baseFmt.includes("-")) return `${y}-${pad(m)}`;
    return `${y}${pad(m)}`;
  }
  const [y, m, d] = parseDayParts(day || dayKeyToday(cfg));
  return sanitizeWorklogFilename(formatDate(new Date(y, m - 1, d), baseFmt));
}

function stripWorklogIds(text) {
  return text.replace(/\[\[#\\?\^[a-z0-9-]+(?:\|([^\]\n]+))?\]\]/gi, "$1")
    .replace(/#\\?\^[a-z0-9-]+|\\?\^[a-z0-9-]+/gi, (m, offset, str) => (
      !m.startsWith("#") && offset > 0 && /[a-z0-9]/i.test(str[offset - 1]) ? m : ""
    ));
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
  const base = String(file.basename || file.name || "");
  const match = /(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(base) || /(?:^|\D)(\d{4})(\d{2})(\d{2})(?:\D|$)/.exec(base);
  if (!match) return "";
  const day = `${match[1]}_${pad(Number(match[2]))}_${pad(Number(match[3]))}`;
  return journalPath(app, cfg, day) === file.path ? day : "";
}

// 列出日记目录下全部符合当前日记命名格式的往期日记，按日期倒序。
export function listJournalDays(app, cfg = {}) {
  let files = [];
  try { files = app?.vault?.getMarkdownFiles?.() || []; } catch { return []; }
  const seen = new Set();
  const out = [];
  for (const file of files) {
    const day = worklogDayFromFile(app, cfg, file);
    if (!day || seen.has(day)) continue;
    seen.add(day);
    out.push({ day, file, path: file.path });
  }
  return out.sort((a, b) => b.day.localeCompare(a.day));
}

// 批量把指定日记中 AI 自动记录（含 🤖）的「项目 -> 任务名」补齐为「[[项目]] -> 任务名」。
export async function wikifyJournalProjects(plugin, { days = [] } = {}) {
  const { host } = resolveKernelContext(plugin);
  const cfg = host.settings || {};
  const vault = host.app.vault;
  const targets = [...new Set((days || []).filter(Boolean))];
  let scanned = 0;
  let updatedFiles = 0;
  let updatedLines = 0;
  let skippedPrivate = 0;
  for (const day of targets) {
    const path = journalPath(host.app, cfg, day);
    const file = vault.getAbstractFileByPath(path);
    if (!isVaultFile(file)) continue;
    if (isPathExcluded(path, cfg.delegate?.excludedDirs)) { skippedPrivate++; continue; }
    const raw = await host.readNote(path);
    if (isPrivateFrontmatter(raw)) { skippedPrivate++; continue; }
    scanned++;
    const preview = J.wikifyAutoLogProjects(raw);
    if (!preview.changed) continue;
    let delta = 0;
    await updateNote(plugin, path, (current) => {
      if (isPrivateFrontmatter(current)) return current;
      const res = J.wikifyAutoLogProjects(current);
      delta = res.count;
      return res.text;
    });
    if (delta > 0) {
      updatedFiles++;
      updatedLines += delta;
    }
  }
  return { scanned, updatedFiles, updatedLines, skippedPrivate };
}

export function collectWorklog(text, { taskStatuses, jobs = [], trigger = "@", dayStartHour = 0 } = {}) {
  const lines = text.split(/\r?\n/);
  const owners = J.ownersOf(lines);
  const byBlock = new Map(jobs.filter((job) => job.blockId && Number(job.startedAt) > 0).map(job => [job.blockId, job]));
  const details = new Map();
  const rows = [];
  const bodyStart = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
  const ignored = ignoredMarkdownLines(lines, bodyStart);
  for (let at = bodyStart; at < lines.length; at++) {
    if (ignored.has(at)) continue;
    const line = lines[at];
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
    if (!J.LIST_RE.test(line) || J.RECORD_LINE_RE.test(line) || J.isGeneratedOutputLine(line)) continue;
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

// 工作日志的整理指令：按「日志 / 周报 / 月报」和界面语言选内置版本，用户可在设置里整段替换。
// 工作记录 JSON 由程序在末尾追加，用户不必也不该拼数据。
const WORKLOG_ARTICLE_ZH = {
  daily: [
    "把下面的工作记录写成一篇连贯的中文短文：按时间先后讲清今天做了什么、结果如何。",
    "只用记录里的事实，不要补时间、状态、结果或评价；只记了任务名称的就只写做了什么。",
    "按当天记录的多少分段：内容少写成一段，内容多就按时间阶段分成 2–4 个自然段，段落间空一行，每段 3–5 句。",
    "用连续的句子成文，不要列表、小标题、加粗、链接或任何注释标记，直接给正文。",
  ],
  weekly: [
    "把下面这一周的工作记录写成一篇连贯的中文周报短文：按工作主题或时间脉络讲清本周主要推进了什么、达成了什么结果。",
    "只用记录里的事实，不要补时间、状态、结果或评价；只记了任务名称的就只写做了什么。",
    "按本周内容多少分成 2–5 个自然段，段落间空一行，每段 3–5 句。",
    "用连续的句子成文，不要列表、小标题、加粗、链接或任何注释标记，直接给正文。",
  ],
  monthly: [
    "把下面这一月的工作记录写成一篇连贯的中文月报短文：按项目或阶段提炼本月主要成果、关键推进与结果。",
    "只用记录里的事实，不要补时间、状态、结果或评价；只记了任务名称的就只写做了什么。",
    "按本月内容多少分成 3–5 个自然段，段落间空一行，每段 3–5 句。",
    "用连续的句子成文，不要列表、小标题、加粗、链接或任何注释标记，直接给正文。",
  ],
};
const WORKLOG_ARTICLE_EN = {
  daily: [
    "Write the given work records as one coherent short article in English: what was done today and how it turned out, in time order.",
    "Use only the recorded facts; do not invent times, statuses, outcomes or opinions. When only a task name is recorded, describe just the task.",
    "Split by the volume of the day: one paragraph when there is little, 2–4 paragraphs grouped by time phase when there is more, separated by a blank line, 3–5 sentences each.",
    "Write flowing sentences: no lists, headings, bold, links or comment markers. Return the body only.",
  ],
  weekly: [
    "Write the given week's work records as one coherent weekly summary in English: what was progressed this week and how it turned out, grouped by theme or timeline.",
    "Use only the recorded facts; do not invent times, statuses, outcomes or opinions. When only a task name is recorded, describe just the task.",
    "Organize into 2–5 paragraphs separated by a blank line, 3–5 sentences each.",
    "Write flowing sentences: no lists, headings, bold, links or comment markers. Return the body only.",
  ],
  monthly: [
    "Write the given month's work records as one coherent monthly summary in English: distill the key outcomes and progress across projects or phases.",
    "Use only the recorded facts; do not invent times, statuses, outcomes or opinions. When only a task name is recorded, describe just the task.",
    "Organize into 3–5 paragraphs separated by a blank line, 3–5 sentences each.",
    "Write flowing sentences: no lists, headings, bold, links or comment markers. Return the body only.",
  ],
};

function normalizeKind(kind) {
  return WORKLOG_KINDS.includes(kind) ? kind : "daily";
}

export function worklogInstruction(cfg = {}, kind = "daily") {
  const custom = String(cfg.worklogPrompt || "").trim();
  if (custom) return custom;
  const k = normalizeKind(kind);
  const pack = currentLanguage() === "en" ? WORKLOG_ARTICLE_EN : WORKLOG_ARTICLE_ZH;
  return (pack[k] || pack.daily).join("\n");
}

function headingFor(kind, label) {
  if (kind === "weekly") return `# ${t("工作周报")} ${label}`;
  if (kind === "monthly") return `# ${t("工作月报")} ${label}`;
  return `# ${t("工作日志")} ${label}`;
}

function emptyBodyFor(kind) {
  if (kind === "weekly") return t("本周没有可整理的任务记录");
  if (kind === "monthly") return t("本月没有可整理的任务记录");
  return t("今天没有可整理的任务记录");
}

async function writeArticle(plugin, rows, provider, cfg, runModel, kind = "daily") {
  const entries = rows.map(({ date, title, time, status, outcome }) => (
    date ? { date, task: title, time, status, outcome } : { task: title, time, status, outcome }
  ));
  const prompt = [worklogInstruction(cfg, kind), JSON.stringify(entries)].join("\n");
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

function resolveWorklogRange(app, cfg, { kind = "daily", now = Date.now(), day = "", month = "" } = {}) {
  const effCfg = withEffectiveDayCutoff(app, cfg);
  const k = normalizeKind(kind);
  const today = dayKey(now, effCfg);
  if (k === "weekly") {
    const anchor = day || today;
    const info = isoWeekInfo(anchor);
    const days = info.days.filter((d) => d <= today);
    const label = worklogLabel(app, effCfg, { kind: "weekly", day: anchor });
    return { kind: k, label, days };
  }
  if (k === "monthly") {
    const mMatch = /^(\d{4})\D(\d{1,2})$/.exec(String(month || "").trim());
    const [ay, am] = mMatch ? [Number(mMatch[1]), Number(mMatch[2])] : parseDayParts(day || today);
    const days = monthDays(ay, am).filter((d) => d <= today);
    const label = worklogLabel(app, effCfg, { kind: "monthly", year: ay, month: am });
    return { kind: k, label, days };
  }
  const target = day || today;
  const label = worklogLabel(app, effCfg, { kind: "daily", day: target });
  return { kind: k, label, days: [target] };
}

async function generateWorklog(plugin, range, path, runModel) {
  const { host, delegation, tracking } = resolveKernelContext(plugin);
  const cfg = withEffectiveDayCutoff(host.app, host.settings, tracking?._standaloneDayCutoff);
  const vault = host.app.vault;
  const { kind, label, days } = range;
  const report = vault.getAbstractFileByPath(path);
  const existing = isVaultFile(report) ? await host.readNote(path) : "";
  if (isPrivateFrontmatter(existing)) throw new Error(t("工作日志跳过私密或已排除的笔记"));

  const sources = [];
  let skippedPrivate = 0;
  for (const d of days) {
    const source = journalPath(host.app, cfg, d);
    if (!isVaultFile(vault.getAbstractFileByPath(source))) continue;
    const raw = await host.readNote(source);
    if (isPathExcluded(source, cfg.delegate?.excludedDirs) || isPrivateFrontmatter(raw)) {
      skippedPrivate++;
      continue;
    }
    sources.push({ day: d, source, raw });
  }
  if (!sources.length) {
    if (skippedPrivate > 0) throw new Error(t("工作日志跳过私密或已排除的笔记"));
    if (kind === "weekly") throw new Error(t("该周没有可用的日记，无法生成周报"));
    if (kind === "monthly") throw new Error(t("该月没有可用的日记，无法生成月报"));
    throw new Error(t("找不到该日日记，无法生成工作日志"));
  }

  const provider = worklogProviders().find(item => item.id === cfg.dailyWorklog?.provider);
  if (!provider) throw new Error(t("请先选择工作日志 Agent"));

  const taskStatuses = await readObsidianTasksStatuses(host.app);
  const allJobs = Object.values(delegation.jobs || {});
  const rows = [];
  for (const { day: d, source, raw } of sources) {
    const jobs = allJobs.filter(job => job.path === source && job.startedAt && dayKey(job.startedAt, cfg) === d);
    const dayRows = collectWorklog(raw, { taskStatuses, jobs, trigger: cfg.delegate?.mentionTrigger, dayStartHour: cfg.dayCutoff });
    const dayLabel = kind === "daily" ? "" : worklogLabel(host.app, cfg, { kind: "daily", day: d });
    for (const row of dayRows) rows.push(dayLabel ? { date: dayLabel, ...row } : row);
  }

  const article = rows.length ? await writeArticle(plugin, rows, provider, cfg, runModel, kind) : emptyBodyFor(kind);
  const stale = () => host._unloaded || host.settings.dataMigration || path !== worklogDir(host.settings) + "/" + label + ".md";
  if (stale()) return null;
  const links = sources.map(({ source }) => `[[${source.replace(/\.md$/, "")}]]`).join(" · ");
  const head = `---\ngenerated_by: agent-deck\n---\n\n${headingFor(kind, label)}\n\n${links}\n\n`;
  const apply = (current) => stale() || isPrivateFrontmatter(current) ? current : composeWorklog(current, head, article);
  if (!isVaultFile(vault.getAbstractFileByPath(path))) {
    await ensureVaultFolder(host.app, path.slice(0, path.lastIndexOf("/")));
    if (stale()) return null;
    if (!vault.getAbstractFileByPath(path)) {
      try { return await vault.create(path, apply(head)); }
      catch (error) { if (!isVaultFile(vault.getAbstractFileByPath(path))) throw error; }
    }
  }
  await updateNote(plugin, path, apply);
  return vault.getAbstractFileByPath(path);
}

export function updateWorklog(plugin, { kind = "daily", now = Date.now(), day = "", month = "", runModel = runJournalModel } = {}) {
  const { host, tracking } = resolveKernelContext(plugin);
  const range = resolveWorklogRange(host.app, withEffectiveDayCutoff(host.app, host.settings, tracking?._standaloneDayCutoff), { kind, now, day, month });
  const path = `${worklogDir(host.settings)}/${range.label}.md`;
  const lockKey = `${range.kind}:${path}`;
  let pending = running.get(plugin);
  if (!pending) running.set(plugin, pending = new Map());
  if (!pending.has(lockKey)) {
    const run = generateWorklog(plugin, range, path, runModel).finally(() => pending.delete(lockKey));
    pending.set(lockKey, run);
  }
  return pending.get(lockKey);
}

export function updateDailyWorklog(plugin, opts = {}) {
  return updateWorklog(plugin, { ...opts, kind: opts.kind || "daily" });
}
