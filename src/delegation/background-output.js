import { resolveDataPaths } from "../data-paths.js";
import { createHash } from "crypto";
import { ensureVaultFolder, serializeNote, updateNote } from "../notes/updates.js";
import { AGENTS, CONFIRM_FIRST, DIRECT_EXECUTE } from "../constants.js";
import { t } from "../i18n.js";
import * as J from "../journal/index.js";
import { cleanUserPrompt } from "../core/prompt-text.js";
import { detectEol, normalizeEol, restoreEol, sanitizeFilename } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

const BACKGROUND_INLINE_LIMIT = 1200;

const RESERVED_ANSWER_PATHS = new WeakMap();

function pickAnswerPath(vault, basePath, disambPath, sessionKey) {
  let claims = RESERVED_ANSWER_PATHS.get(vault);
  if (!claims) RESERVED_ANSWER_PATHS.set(vault, claims = new Map());
  const owner = claims.get(basePath);
  const taken = Boolean(vault.getAbstractFileByPath(basePath)) || Boolean(owner && owner !== sessionKey);
  const picked = taken ? disambPath : basePath;
  claims.set(picked, sessionKey);
  return picked;
}

function formatLocalDate(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const pad = (v) => String(v).padStart(2, "0");
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return { date, month: date.slice(0, 7) };
}

function buildAnswerHeader(title, job, date) {
  const agentName = AGENTS[job.agent]?.name || job.agent || "Agent";
  const lines = [
    `# ${title}`,
    "",
    `- 日期：${date}`,
    `- 助手：${agentName}`,
  ];
  if (job.path) {
    const cleanPath = String(job.path).replace(/\.md$/i, "");
    const base = cleanPath.split("/").pop() || cleanPath;
    const ref = job.blockId ? `${cleanPath}#^${job.blockId}` : cleanPath;
    lines.push(`- 来源：[[${ref}|${base}]]`);
  }
  return lines.join("\n");
}

function hasRoundHeading(text, n) {
  return new RegExp(`^##\\s+第\\s*${n}\\s*轮\\s*$`, "m").test(normalizeEol(text));
}

function isLegacyAnswerFile(text) {
  const norm = normalizeEol(text);
  return /^##\s+回答\s*$/m.test(norm) && !/^##\s+第\s*\d+\s*轮\s*$/m.test(norm);
}

// Remove note locators and plugin bookkeeping, preserving code and working links.
export function cleanBackgroundText(raw, job = {}) {
  const lines = normalizeEol(raw).split("\n");
  const fenced = J.fencedLines(lines);
  return lines.flatMap((line, i) => {
    if (fenced.has(i)) return [line];
    const trimmed = line.trim();
    if (
      J.parseLink(line)
      || /^\s*(?:（来自 Obsidian：.*）|\(From Obsidian:\s*.*\))\s*$/i.test(line)
      || trimmed === CONFIRM_FIRST
      || trimmed === t(CONFIRM_FIRST)
      || trimmed === DIRECT_EXECUTE
      || trimmed === t(DIRECT_EXECUTE)
    ) return [];
    const metadata = /^\s*(?:[-*+]\s+)?(?:会话(?:ID|号)?|session(?:Id| ID)?|blockId|定位符|标识符)\s*[:：]\s*`?([^`]+?)`?\s*$/i.exec(line);
    if (metadata && ([job.sessionId, job.blockId, job.id].includes(metadata[1]) || J.isDeckBlockId(metadata[1]) || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(metadata[1]))) return [];
    line = line.replace(/<!--\s*(?:ad-(?:turn|summary(?:-pending)?|clock):[^>]*|\/?agent-deck(?:-conversation|:)[^>]*)-->/g, "");
    const id = J.blockIdOf(line);
    if (id) line = J.stripBlockId(line);
    return [line];
  }).join("\n").trim();
}

export function backgroundRounds(messages) {
  const rounds = [];
  for (const message of messages) {
    if (message.role === "user") {
      const ask = cleanUserPrompt(message.text);
      if (ask) rounds.push({ n: rounds.length + 1, ask, said: "" });
    } else if (message.role === "assistant" && message.text) {
      if (!rounds.length) rounds.push({ n: 1, ask: "", said: "" });
      const round = rounds.at(-1);
      round.said = [round.said, message.text].filter(Boolean).join("\n\n");
    }
  }
  return rounds;
}

export function backgroundQuestion(job, round) {
  const users = (job.conversation || []).filter(message => message.role === "user");
  const raw = (round.n || 1) === 1 && job.question ? job.question
    : round.ask || users[(round.n || 1) - 1]?.text || job.question || job.blockText || job.prompt || job.name || "";
  const lines = cleanBackgroundText(raw, job).split("\n");
  const task = J.kwLine(lines[0]);
  if (task) lines[0] = task.body.replace(/^🤖\s*/, "");
  return lines.join("\n");
}

export async function saveBackgroundAnswer(plugin, job, round) {
  const reply = cleanBackgroundText(round.said, job);
  if ([...reply].length <= BACKGROUND_INLINE_LIMIT) return reply;
  const ctx = resolveKernelContext(plugin);
  const settings = ctx.host.settings || {};
  const vault = ctx.host.app.vault;
  const question = backgroundQuestion(job, round);
  const title = cleanBackgroundText(job.name || "问答", job).split(/\r?\n/)[0].replace(/^#+\s*/, "") || "问答";
  const name = sanitizeFilename(title, { fallback: "问答", maxLen: 60 });
  const n = round.n || 1;
  const files = (job.backgroundFiles ||= {});
  const qaCap = Math.min(Number(settings.conclusionMaxQA) || 180, 160);
  const summary = J.conclusionSentence(reply, qaCap).replace(/\s+/g, " ").trim();
  const prior = files[n];
  if (prior?.path && prior?.hash && !prior?.round) {
    const legacyLink = `📄 [[${prior.path}|完整回答]]`;
    return summary ? `${summary} · ${legacyLink}` : legacyLink;
  }
  const suffix = createHash("sha256").update(normalizeEol(job.sessionId || job.id || title)).digest("hex").slice(0, 10);
  const { date, month } = formatLocalDate(round.at || job.startedAt || Date.now());
  const answersDir = resolveDataPaths(settings).answersDir;
  const existingConsolidated = Object.values(files).find((f) => f?.path && (!f?.hash || f?.round))?.path || "";
  let targetPath = job.backgroundFile || (prior?.path && (!prior?.hash || prior?.round) ? prior.path : "") || existingConsolidated;
  if (!targetPath) {
    const basePath = `${answersDir}/${month}/${date}-${name}.md`;
    const disambPath = `${answersDir}/${month}/${date}-${name}-${suffix.slice(0, 4)}.md`;
    targetPath = pickAnswerPath(vault, basePath, disambPath, String(job.sessionId || job.id || title));
  }
  const heading = `## 第 ${n} 轮`;
  const roundSection = `${heading}\n\n### 问题\n\n${question}\n\n### 回答\n\n${reply}`;
  const initialBody = `${buildAnswerHeader(title, job, date)}\n\n${roundSection}\n`;
  const folder = targetPath.includes("/") ? targetPath.slice(0, targetPath.lastIndexOf("/")) : answersDir;
  await ensureVaultFolder(ctx.host.app, folder, plugin);
  await serializeNote(plugin, targetPath, async () => vault.getAbstractFileByPath(targetPath) || await vault.create(targetPath, initialBody));
  let usedLegacy = false;
  await updateNote(plugin, targetPath, (current) => {
    if (isLegacyAnswerFile(current)) { usedLegacy = true; return current; }
    if (hasRoundHeading(current, n) || (prior?.path === targetPath && prior?.round === n)) return current;
    const eol = detectEol(current);
    const trimmed = normalizeEol(current).trimEnd();
    return restoreEol(`${trimmed}\n\n${roundSection}\n`, eol);
  });
  if (!usedLegacy) {
    job.backgroundFile = targetPath;
    files[n] = { path: targetPath, round: n };
  }
  const link = usedLegacy ? `📄 [[${targetPath}|完整回答]]` : `📄 [[${targetPath}#第 ${n} 轮|完整回答]]`;
  return summary ? `${summary} · ${link}` : link;
}

export function clearBackgroundPending(text, job, round) {
  const src = String(text || "");
  const eol = detectEol(src);
  const markers = [J.sessionMarker('summary-pending', job.sessionId, round), `<!-- ad-summary-pending:${job.sessionId}:${round} -->`];
  const out = normalizeEol(src).split('\n').filter((line, i, lines) => !(markers.some(marker => line.endsWith(marker)) && /^\s*[-*+] ⏳ 第\d+轮：总结暂未生成 /.test(line) && !J.hasDescendants(lines, i))).join('\n');
  return restoreEol(out, eol);
}
