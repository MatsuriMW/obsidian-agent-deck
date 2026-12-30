// In-place Fractal Task Board model, Markdown extraction, card mutations, and sibling context.

import { AGENTS, truncate } from "../constants.js";
import { currentLanguage, t } from "../i18n.js";
import { activeJob } from "../delegation/workflow.js";
import * as J from "../journal/index.js";
import { frontmatterEnd, parseMirrorRef } from "../core/outline.js";
import { taskMention, stripTaskMention } from "../delegation/task-mentions.js";
import { normalizeJobState } from "./session-groups.js";
import { parseTaskHandoff } from "../context-core/task-handoff.js";

const REDISPATCHABLE_TASK_KEYWORDS = new Set([
  "ERRORED", "FAILED", "CANCELED", "CANCELLED", "NEEDOK",
  "HITLIMIT", "PAUSED", "SUSPENDED", "WAITING", "WAIT", "TOREVIEW",
]);

export function canRedispatchBoardCard(card) {
  if (!card || card.activeJob || card.isMirror) return false;
  return REDISPATCHABLE_TASK_KEYWORDS.has(String(card.kw || "").toUpperCase());
}

const BOARD_COLUMNS = [
  { id: "todo", label: "TODO", targetKw: "TODO" },
  { id: "doing", label: "DOING", targetKw: "DOING" },
  { id: "review", label: "待确认", targetKw: "NEEDOK" },
  { id: "done", label: "DONE", targetKw: "DONE" },
];

const SCOPE_FILE_RE = /(?:^|[\s"'`([{:：,;，；])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:js|mjs|cjs|ts|tsx|jsx|css|scss|md|json|swift|py|go|rs|yml|yaml|html|txt|c|h))\b/g;

export function extractScopeTokens(text = "") {
  const src = String(text || "");
  if (!src) return [];
  const out = [];
  const seen = new Set();
  for (const m of src.matchAll(SCOPE_FILE_RE)) {
    const startIdx = (m.index || 0) + (m[0].length - m[1].length);
    if (startIdx >= 3 && src.slice(Math.max(0, startIdx - 12), startIdx).includes("://")) continue;
    const token = m[1].replace(/^\.\//, "").trim();
    if (!token) continue;
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(token);
  }
  return out;
}

export function classifyTaskStatusColumn(kw = "", state = "") {
  const upper = String(kw || "").toUpperCase();
  if (["DONE", "CANCELED", "CANCELLED", "FAILED"].includes(upper) || state === "done" || state === "cancelled") return "done";
  if (["DOING", "NOW", "IN-PROGRESS", "DELEGATED"].includes(upper) || state === "run") return "doing";
  if (["NEEDOK", "TOREVIEW", "WAITING", "WAIT", "PAUSED", "SUSPENDED", "ERRORED", "HITLIMIT"].includes(upper) || state === "needs-approval" || state === "error" || state === "limit") return "review";
  return "todo";
}

function boardCardTitleSource(rawBody = "", trigger = "@") {
  const withoutMention = stripTaskMention(rawBody, trigger);
  return J.stripBlockId(withoutMention)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^🤖\s*/u, "")
    .replace(/^\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?\s*/, "")
    .trim();
}

export function cleanBoardCardTitle(rawBody = "", trigger = "@") {
  return J.stripInlineTitleMarkup(boardCardTitleSource(rawBody, trigger));
}

/** Card title source with inline Markdown kept for board rendering. */
export function cleanBoardCardTitleMarkdown(rawBody = "", trigger = "@") {
  return boardCardTitleSource(rawBody, trigger).replace(/\s+/g, " ").trim();
}

/**
 * Extract parent task blocks that contain >= 2 direct child task items for in-place Fractal Kanban projection.
 */
export function extractTaskBoardGroups(text, { trackedIds = new Set(), trigger = "@", fileBoard = false } = {}) {
  if (!text) return [];
  const lines = String(text).split(/\r?\n/);
  const fenced = J.fencedLines(lines);
  const titleCounts = new Map();
  const out = [];

  const parseChildCard = (k, endLine, _directChildIndent) => {
    const mirror = parseMirrorRef(lines[k]);
    const childKw = J.kwLine(lines[k]);
    if (!mirror && (!childKw || !childKw.kw)) return null;

    const cardEnd = J.subtreeLastLine(lines, k, endLine);

    let mention = null;
    try { mention = taskMention(lines[k], trigger); } catch { mention = null; }
    let link = null;
    let latestConclusion = "";
    const subCards = [];
    let subIndent = -1;
    for (let m = k + 1; m <= cardEnd; m++) {
      if (fenced.has(m)) continue;
      if (!lines[m].trim()) continue;
      const w = J.width(lines[m]);
      if (subIndent < 0) subIndent = w;
      if (!link) {
        const parsedLink = J.parseLink(lines[m]);
        if (parsedLink) link = parsedLink;
      }
      const conclusion = J.extractConclusionBody(lines[m]);
      if (conclusion) latestConclusion = conclusion;
      if (w === subIndent && J.LIST_RE.test(lines[m]) && !J.RECORD_LINE_RE.test(lines[m]) && !J.isGeneratedOutputLine(lines[m])) {
        const subKw = J.kwLine(lines[m]);
        const subMirror = parseMirrorRef(lines[m]);
        if (subMirror || (subKw && subKw.kw)) {
          let subMention = null;
          try { subMention = taskMention(lines[m], trigger); } catch { subMention = null; }
          let subLink = null;
          let subEnd = m;
          for (let s = m + 1; s <= cardEnd; s++) {
            if (!lines[s].trim()) continue;
            if (J.width(lines[s]) <= subIndent) break;
            subEnd = s;
            if (!fenced.has(s) && !subLink) subLink = J.parseLink(lines[s]);
          }
          const subTitleMarkdown = subMirror
            ? (subMirror.alias || subMirror.target)
            : (cleanBoardCardTitleMarkdown(subKw.body, trigger) || subKw.body);
          subCards.push({
            line: m,
            endLine: subEnd,
            kw: subKw?.kw || "TODO",
            column: classifyTaskStatusColumn(subKw?.kw || "TODO"),
            blockId: subKw?.blockId || "",
            title: subMirror ? (subMirror.alias || subMirror.target) : (cleanBoardCardTitle(subKw.body, trigger) || subTitleMarkdown),
            titleMarkdown: subTitleMarkdown,
            agent: subLink?.agent || subMention?.agent || "",
            sid: subLink?.sid || "",
            hasLink: Boolean(subLink),
            latestConclusion: "",
            mirror: subMirror,
            isMirror: Boolean(subMirror),
            parentLine: k,
          });
        }
      }
    }

    const bodyText = childKw?.body || mirror?.alias || mirror?.target || "";
    const titleMarkdown = mirror
      ? (mirror.alias || `${mirror.target}#^${mirror.blockId}`)
      : (cleanBoardCardTitleMarkdown(bodyText, trigger) || bodyText);
    return {
      line: k,
      endLine: cardEnd,
      kw: childKw?.kw || "TODO",
      column: classifyTaskStatusColumn(childKw?.kw || "TODO"),
      blockId: childKw?.blockId || "",
      title: mirror ? titleMarkdown : (cleanBoardCardTitle(bodyText, trigger) || titleMarkdown),
      titleMarkdown,
      agent: link?.agent || mention?.agent || "",
      sid: link?.sid || "",
      hasLink: Boolean(link),
      latestConclusion,
      mirror,
      isMirror: Boolean(mirror),
      subCards,
      childCardCount: subCards.length,
      childDoneCount: subCards.filter((c) => c.column === "done").length,
      subBoardKey: "",
    };
  };

  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i) || !J.LIST_RE.test(lines[i])) continue;
    if (J.RECORD_LINE_RE.test(lines[i]) || J.isGeneratedOutputLine(lines[i])) continue;
    const parentKw = J.kwLine(lines[i]);
    if (!parentKw) continue;
    const parentIndent = J.width(lines[i]);
    const endLine = J.subtreeLastLine(lines, i);
    if (endLine === i) continue;

    let directChildIndent = -1;
    for (let k = i + 1; k <= endLine; k++) {
      if (fenced.has(k) || !lines[k].trim()) continue;
      directChildIndent = J.width(lines[k]);
      break;
    }
    if (directChildIndent <= parentIndent) continue;

    const cards = [];
    for (let k = i + 1; k <= endLine; k++) {
      if (fenced.has(k) || !lines[k].trim()) continue;
      if (J.width(lines[k]) !== directChildIndent) continue;
      if (!J.LIST_RE.test(lines[k]) || J.RECORD_LINE_RE.test(lines[k]) || J.isGeneratedOutputLine(lines[k])) continue;
      const card = parseChildCard(k, endLine, directChildIndent);
      if (!card) continue;
      cards.push(card);
      k = card.endLine;
    }

    if (cards.length < 2) continue;
    const baseTitle = cleanBoardCardTitle(parentKw.body, trigger) || parentKw.body;
    const occ = (titleCounts.get(baseTitle) || 0) + 1;
    titleCounts.set(baseTitle, occ);
    const stableKey = `board:${baseTitle}${occ > 1 ? `#${occ}` : ""}`;
    const key = parentKw.blockId || stableKey;
    out.push({
      key,
      stableKey,
      line: i,
      endLine,
      indent: parentIndent,
      title: baseTitle,
      kw: parentKw.kw,
      tracked: Boolean(J.isDeckBlockId(parentKw.blockId) || trackedIds.has(parentKw.blockId) || parentKw.body.startsWith("🤖")),
      cards,
      topLevel: true,
    });
  }

  // 文件级看板：整篇笔记没有"母项 + 子项"结构时（比如 spec/规则清单），
  // 用最后一个非列表行当锚点合成一个根，顶层列表项直接当卡片。
  if (fileBoard && !out.length) {
    const cards = [];
    const from = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
    for (let k = from; k < lines.length; k++) {
      if (fenced.has(k) || !lines[k].trim()) continue;
      if (J.width(lines[k]) !== 0) continue;
      if (!J.LIST_RE.test(lines[k]) || J.RECORD_LINE_RE.test(lines[k]) || J.isGeneratedOutputLine(lines[k])) continue;
      const card = parseChildCard(k, lines.length - 1, 0);
      if (!card) continue;
      cards.push(card);
      k = card.endLine;
    }
    const firstCard = cards.length ? Math.min(...cards.map((c) => c.line)) : -1;
    if (cards.length >= 2 && firstCard > from) {
      const anchor = firstCard - 1;
      const heading = lines.slice(0, firstCard).find((l) => /^#{1,6}\s+\S/.test(l));
      const title = (heading ? heading.replace(/^#{1,6}\s+/, "") : "").trim() || t("整篇笔记");
      out.push({
        key: `fileboard:${title}`,
        stableKey: `fileboard:${title}`,
        line: anchor,
        endLine: lines.length - 1,
        indent: -1,
        title,
        kw: null,
        tracked: false,
        cards,
        topLevel: true,
        fileBoard: true,
      });
    }
  }

  const byLine = new Map(out.map((g) => [g.line, g]));
  for (const g of out) {
    g.topLevel = !out.some((outer) => outer !== g && outer.line < g.line && g.line <= outer.endLine);
    for (const card of g.cards) {
      const sub = byLine.get(card.line);
      if (sub) card.subBoardKey = sub.key;
      for (const child of card.subCards || []) {
        const subChild = byLine.get(child.line);
        if (!subChild) continue;
        child.subBoardKey = subChild.key;
        child.childCardCount = subChild.cards.length;
        child.childDoneCount = subChild.cards.filter((entry) => entry.column === "done").length;
      }
    }
  }
  return out;
}

export function queuedStageMapForWave(wave) {
  const map = new Map();
  if (!wave || wave.state !== "waiting") return map;
  for (const batch of wave.queuedStages || []) {
    const st = Math.max(1, Number(batch?.stage) || 1);
    for (const task of batch?.tasks || []) {
      if (task?.blockId) map.set(task.blockId, st);
    }
  }
  return map;
}

function enrichCardWithRuntime(card, plugin, resolveMirror = null, queuedStagesByBlockId = null) {
  let base = { ...card };
  if (base.isMirror && base.mirror && typeof resolveMirror === "function") {
    const resolved = resolveMirror(base.mirror);
    if (resolved) {
      base = {
        ...base,
        title: resolved.title || base.title,
        titleMarkdown: resolved.titleMarkdown || resolved.title || base.titleMarkdown || base.title,
        kw: resolved.kw || base.kw,
        column: resolved.column || base.column,
        agent: resolved.agent || base.agent,
        sid: resolved.sid || base.sid,
        hasLink: Boolean(resolved.hasLink || base.hasLink),
        latestConclusion: resolved.latestConclusion || base.latestConclusion,
        mirrorTarget: resolved.mirrorTarget || null,
      };
    }
  }
  const jobs = Object.values(plugin?.jobs || {});
  const matches = jobs.filter((j) =>
    (base.blockId && j.blockId === base.blockId) ||
    (base.sid && j.sessionId === base.sid) ||
    (j.line === base.line && j.name && base.title.includes(j.name.slice(0, 12))),
  );
  const job = matches.find((j) => activeJob(j))
    || matches.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0]
    || null;
  const liveMeta = base.sid ? plugin?.usage?.meta?.get?.(base.sid) : null;
  const effectiveState = job && activeJob(job) ? normalizeJobState(job) : (liveMeta?.state || "");
  const colId = effectiveState ? classifyTaskStatusColumn(base.kw, effectiveState) : base.column;
  const queuedStage = base.blockId && queuedStagesByBlockId?.get ? (queuedStagesByBlockId.get(base.blockId) || 0) : 0;
  return {
    ...base,
    column: colId,
    agent: job?.agent || base.agent,
    activeJob: job && activeJob(job) ? job : null,
    liveState: effectiveState,
    cwd: job?.cwd || liveMeta?.cwd || base.cwd || "",
    step: job?.step || liveMeta?.step || "",
    queuedStage,
  };
}

export function boardCardPinId(card) {
  if (!card) return "";
  if (card.isMirror && card.mirror?.blockId) {
    return `mirror:${String(card.mirror.target || "").trim()}#${card.mirror.blockId}`;
  }
  if (card.blockId) return `block:${card.blockId}`;
  const title = String(card.title || "").trim();
  return title ? `title:${title}` : "";
}

export function boardCardPinKey(card) {
  return card?.pinKey || boardCardPinId(card);
}

function assignBoardPinKeys(cards) {
  const counts = new Map();
  for (const card of [...(cards || [])].sort((a, b) => (a.line ?? 0) - (b.line ?? 0))) {
    const base = boardCardPinId(card);
    if (!base) continue;
    if (base.startsWith("title:")) {
      const n = (counts.get(base) || 0) + 1;
      counts.set(base, n);
      card.pinKey = `${base}#${n}`;
    } else {
      card.pinKey = base;
    }
  }
}

export function sortBoardCardsByPins(columns, pinnedIds = []) {
  const pins = new Set(pinnedIds || []);
  if (!columns || !pins.size) return columns;
  for (const col of columns) {
    if (!Array.isArray(col?.cards)) continue;
    col.cards = col.cards
      .map((card, index) => ({
        card,
        index,
        pinned: pins.has(boardCardPinKey(card)) || pins.has(boardCardPinId(card)) ? 0 : 1,
      }))
      .sort((a, b) => a.pinned - b.pinned || a.index - b.index)
      .map((item) => item.card);
  }
  return columns;
}

/** Remember display-only pin ids for one board, without touching the Markdown source. */
export function applyTaskBoardPins(settings, boardKey, ids = [], pinned = true) {
  if (!settings || !boardKey) return [];
  const pins = (settings.taskBoardPins ||= {});
  const list = new Set(Array.isArray(pins[boardKey]) ? pins[boardKey] : []);
  for (const id of ids) {
    if (!id) continue;
    if (pinned) list.add(id);
    else list.delete(id);
  }
  if (list.size) pins[boardKey] = [...list];
  else delete pins[boardKey];
  return [...list];
}

export function buildTaskBoardModel(
  group,
  plugin = null,
  { groupBy = "status", resolveMirror = null, pinnedIds = [], queuedStagesByBlockId = null } = {},
) {
  const enriched = (group?.cards || []).map((c) => enrichCardWithRuntime(c, plugin, resolveMirror, queuedStagesByBlockId));
  const groupedCards = enriched.filter((c) => (c.subCards || []).length > 0);
  const canGroupByChildren = groupedCards.length > 0;
  const activeGroupBy = groupBy === "children" && canGroupByChildren ? "children" : "status";

  let columns;
  if (activeGroupBy === "children") {
    columns = groupedCards.map((parent) => ({
      id: `parent:${parent.line}`,
      label: truncate(parent.title, 26),
      targetParentLine: parent.line,
      cards: (parent.subCards || []).map((sc) => enrichCardWithRuntime(sc, plugin, resolveMirror, queuedStagesByBlockId)),
    }));
    const leaves = enriched.filter((c) => !(c.subCards || []).length);
    if (leaves.length) {
      columns.push({
        id: `parent:${group.line}`,
        label: t("未分组"),
        targetParentLine: group.line,
        cards: leaves,
      });
    }
  } else {
    columns = BOARD_COLUMNS.map((col) => ({ ...col, cards: [] }));
    const byCol = new Map(columns.map((c) => [c.id, c]));
    for (const card of enriched) {
      const col = byCol.get(card.column) || columns[0];
      col.cards.push(card);
    }
  }

  const allCards = activeGroupBy === "children" ? columns.flatMap((c) => c.cards) : enriched;
  assignBoardPinKeys(allCards);
  sortBoardCardsByPins(columns, pinnedIds);
  const doneCount = allCards.filter((c) => c.column === "done").length;
  const doingCount = allCards.filter((c) => c.column === "doing").length;
  const reviewCount = allCards.filter((c) => c.column === "review").length;
  const todoCount = allCards.filter((c) => c.column === "todo").length;

  return {
    key: group.key,
    stableKey: group.stableKey,
    line: group.line,
    title: group.title,
    groupBy: activeGroupBy,
    canGroupByChildren,
    columns,
    stats: {
      total: allCards.length,
      done: doneCount,
      doing: doingCount,
      review: reviewCount,
      todo: todoCount,
      progressPct: allCards.length ? Math.round((doneCount / allCards.length) * 100) : 0,
    },
    todoDispatchCount: allCards.filter((c) => c.column === "todo" && !c.hasLink && !c.activeJob && !c.isMirror && !c.queuedStage).length,
  };
}

/**
 * Insert a new child task card cleanly under a parent task block in Markdown.
 */
export function insertTaskBoardCard(text, parentLine, { title = "", column = "todo", agent = "" } = {}) {
  const cleanTitle = String(title || "").trim();
  if (!cleanTitle) return text;
  const lines = String(text || "").split(/\r?\n/);
  if (parentLine < 0 || parentLine >= lines.length) return text;
  const col = BOARD_COLUMNS.find((c) => c.id === column) || BOARD_COLUMNS[0];
  const indent = J.childIndent(lines, parentLine);
  const insertAt = J.subtreeEnd(lines, parentLine);
  const mention = agent ? ` @${agent}` : "";
  lines.splice(insertAt, 0, `${indent}- ${col.targetKw} ${cleanTitle}${mention}`);
  return lines.join("\n");
}

/**
 * Set or clear the @agent mention on a board card line without touching block IDs or status.
 */
export function setTaskBoardCardAgent(text, cardLine, agent = "", trigger = "@") {
  const lines = String(text || "").split(/\r?\n/);
  if (cardLine < 0 || cardLine >= lines.length) return text;
  const raw = lines[cardLine];
  const blockId = J.blockIdOf(raw);
  const withoutId = J.stripBlockId(raw);
  const cleaned = stripTaskMention(withoutId, trigger).trimEnd();
  const nextBody = agent ? `${cleaned} ${trigger}${agent}` : cleaned;
  lines[cardLine] = blockId ? `${nextBody} ^${blockId}` : nextBody;
  return lines.join("\n");
}

/**
 * Move a card subtree in Markdown: supports status change, reordering within/across columns,
 * and re-parenting when moving across child-group columns.
 */
export function moveTaskBoardCardSubtree(text, cardLine, { targetColumn = "", beforeLine = -1, targetParentLine = -1 } = {}) {
  let working = text;
  if (targetColumn) {
    working = moveTaskBoardCardStatus(working, cardLine, targetColumn);
  }
  if (beforeLine < 0 && targetParentLine < 0) return working;

  const lines = working.split(/\r?\n/);
  if (cardLine < 0 || cardLine >= lines.length) return working;
  const srcEnd = J.subtreeLastLine(lines, cardLine) + 1;

  const chunk = lines.slice(cardLine, srcEnd);
  let targetIndent = (/^\s*/.exec(lines[cardLine]) || [""])[0];
  if (targetParentLine >= 0 && targetParentLine < lines.length) {
    targetIndent = J.childIndent(lines, targetParentLine);
  }
  const srcIndent = (/^\s*/.exec(chunk[0]) || [""])[0];
  const reindented = chunk.map((l) => {
    if (!l.trim()) return l;
    return l.startsWith(srcIndent) ? targetIndent + l.slice(srcIndent.length) : l;
  });

  let insertAt = -1;
  if (beforeLine >= 0 && beforeLine <= lines.length) {
    insertAt = beforeLine;
  } else if (targetParentLine >= 0 && targetParentLine < lines.length) {
    insertAt = J.subtreeLastLine(lines, targetParentLine) + 1;
  }
  if (insertAt < 0 || (insertAt >= cardLine && insertAt <= srcEnd)) return working;

  const count = srcEnd - cardLine;
  lines.splice(cardLine, count);
  const adjustedAt = insertAt > cardLine ? insertAt - count : insertAt;
  lines.splice(adjustedAt, 0, ...reindented);
  return lines.join("\n");
}

/**
 * Delete whole board card subtrees (the task line plus its records and child lines).
 * Selected line numbers are resolved against the original text first, so overlapping
 * or nested selections can never shift later deletions onto unrelated lines.
 */
export function deleteTaskBoardCards(text, cardLines = []) {
  const lines = String(text || "").split(/\r?\n/);
  const unique = [...new Set((cardLines || []).filter((n) => Number.isInteger(n) && n >= 0))];
  const ranges = [];
  for (const line of unique) {
    if (line >= lines.length || !J.LIST_RE.test(lines[line])) continue;
    ranges.push({ from: line, to: J.subtreeLastLine(lines, line) + 1 });
  }
  ranges.sort((a, b) => a.from - b.from);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    lines.splice(merged[i].from, merged[i].to - merged[i].from);
  }
  return lines.join("\n");
}

/**
 * Build a concise sibling division-of-labor summary (plus optional upstream stage handoff)
 * for Harness delegation context (Stage B).
 */
export function buildBoardSiblingContext(model, activeCardLine = -1, { upstreamReports = [], stage = 1, totalStages = 1 } = {}) {
  if (!model || !Array.isArray(model.columns)) return "";
  const sanitizeBoardTitle = (raw = "") => {
    let title = String(raw || "");
    const mirrorSub = /#\^([a-z0-9-]+)$/i.exec(title);
    if (mirrorSub && (J.isDeckBlockId(mirrorSub[1]) || J.isLegacyBlockId(mirrorSub[1]))) {
      title = title.slice(0, mirrorSub.index).trim();
    } else {
      const id = J.blockIdOf(title);
      if (id && (J.isDeckBlockId(id) || J.isLegacyBlockId(id))) title = J.stripBlockId(title);
    }
    return title;
  };
  const isEn = currentLanguage() === "en";
  const lines = [];
  for (const col of model.columns) {
    for (const card of col.cards) {
      if (card.line === activeCardLine) continue;
      const who = card.agent ? ` (${AGENTS[card.agent]?.short || card.agent})` : "";
      const title = sanitizeBoardTitle(card.title);
      const tag = card.stage && card.stage !== stage ? (isEn ? `Batch ${card.stage}` : `第 ${card.stage} 批`) : col.id.toUpperCase();
      const scope = (card.scopeTokens?.length ? card.scopeTokens : extractScopeTokens(`${card.title || ""} ${card.detail || ""}`)).slice(0, 3);
      const scopeNote = scope.length ? (isEn ? ` [Scope: ${scope.join(", ")}]` : ` [涉及：${scope.join(", ")}]`) : "";
      lines.push(`- [${tag}] ${title}${who}${scopeNote}`);
      if (lines.length >= 10) break;
    }
    if (lines.length >= 10) break;
  }
  const sections = [];
  if (lines.length) {
    const cleanTitle = sanitizeBoardTitle(model.title);
    const stageTag = totalStages > 1 ? (isEn ? ` · Batch ${stage}/${totalStages}` : ` · 第 ${stage}/${totalStages} 批`) : "";
    sections.push(`${t("同看板协同分工（母任务：{title}）：", { title: cleanTitle + stageTag })}\n${lines.join("\n")}\n${t("你只负责当前子任务，请严格限定在自身范围与验收标准内，不要改动其他并行队员负责的内容。")}`);
  }
  if (Array.isArray(upstreamReports) && upstreamReports.length) {
    const prevLines = upstreamReports.slice(0, 8).map((r) => {
      const who = r.agent ? (AGENTS[r.agent]?.short || r.agent) : "Agent";
      const status = isEn
        ? (r.state === "done" ? "done" : (r.state === "error" ? "failed" : r.state || ""))
        : (r.state === "done" ? "已完成" : (r.state === "error" ? "失败" : r.state || ""));
      const summary = truncate(String(r.output || r.error || "").replace(/\s+/g, " ").trim(), 600);
      const archiveRef = r.answerAbsPath || r.answerLink;
      const link = archiveRef ? (isEn ? ` (Full archive: ${archiveRef})` : `（完整归档：${archiveRef}）`) : "";
      const parsedHandoff = r.blockText ? parseTaskHandoff(r.blockText) : null;
      const delivs = r.deliverables?.length ? r.deliverables : (parsedHandoff?.deliverables || []).map((d) => d.label || d.path || d.raw);
      const checks = r.checks?.length ? r.checks : (parsedHandoff?.checks || []);
      const next = r.next?.length ? r.next : (parsedHandoff?.next || []);
      const handoffBits = [
        delivs?.length ? (isEn ? `Deliverables: ${delivs.slice(0, 3).join(", ")}` : `产物：${delivs.slice(0, 3).join(", ")}`) : "",
        checks?.length ? (isEn ? `Checks: ${checks.slice(0, 2).join("; ")}` : `验证：${checks.slice(0, 2).join("；")}`) : "",
        next?.length ? (isEn ? `Next: ${next.slice(0, 2).join("; ")}` : `待办：${next.slice(0, 2).join("；")}`) : "",
      ].filter(Boolean).join(isEn ? "; " : "；");
      const handoffTail = handoffBits ? ` [${truncate(handoffBits, 240)}]` : "";
      return `- ${sanitizeBoardTitle(r.title)} (${who}, ${status})${link}${handoffTail}${summary ? (isEn ? `: ${summary}` : `：${summary}`) : ""}`;
    });
    sections.push(`${t("前序阶段已完成产出摘要（可直接衔接，勿重复造轮子）：")}\n${prevLines.join("\n")}`);
  }
  return sections.join("\n\n");
}

/**
 * Atomically update a child task card's standard Markdown keyword when moving across Fractal Board columns.
 */
export function moveTaskBoardCardStatus(text, cardLine, targetColumn) {
  const col = BOARD_COLUMNS.find((c) => c.id === targetColumn);
  if (!col) return text;
  const lines = String(text || "").split(/\r?\n/);
  if (cardLine < 0 || cardLine >= lines.length) return text;
  const next = J.rewriteTaskLineStatus(lines[cardLine], col.targetKw, { keepCheckboxOnly: true });
  if (next === null) return text;
  lines[cardLine] = next;
  return lines.join("\n");
}
