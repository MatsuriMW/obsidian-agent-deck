// Multi-block journal outline mutations: dropKind, clocksLast, bindInto, nestTask, mergeTasks.

import { AGENTS, DEFAULT_RECORD_RULES, resolveRecordRules } from "../constants.js";
import { t } from "../i18n.js";
import { detectEol, normalizeEol } from "../infra/platform.js";
import { LIST_RE, width, fencedLines, frontmatterEnd, ignoredMarkdownLines, indentedCodeBlockLines, markOwner, subtreeEnd, subtreeLastLine } from "../core/outline.js";
import { blockIdOf, boldAutoTitle, resultText, stripInlineTitleMarkup, summarizeAutoTitle } from "./text.js";
import {
  AGENT_KW_RE,
  AUTO_MARK,
  CLOCK_RE,
  DONE_KWS,
  MARKER_RE,
  OPEN_KWS,
  RECORD_LINE_RE,
  childIndent,
  clockLine,
  ensureBlockId,
  formatAutoTaskLine,
  formatSessionTaskLine,
  hasDescendants,
  isAgentClockLine,
  isDeckBlockId,
  kwForState,
  kwLine,
  linkLine,
  linkUnder,
  makeBlockId,
  ownedBySession,
  parseLink,
  shortSessionId,
  splitTask,
  taskItems,
  uniqueTaskLine,
  workKey,
} from "./core.js";

const EMPTY_ITEM_RE = /^(\s*(?:[-*+]|\d+[.)]))\s*$/;

/** Locate a unique task line by block ID or exact raw line outside frontmatter and code blocks. */
export function locateStatusTask(text, target) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const bodyStart = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
  const ignored = ignoredMarkdownLines(lines, bodyStart);
  const indented = indentedCodeBlockLines(lines, bodyStart, ignored);
  const wantRaw = String(target?.raw || "").replace(/\r$/, "");
  const id = blockIdOf(wantRaw);
  const hits = lines.flatMap((raw, n) => (
    n >= bodyStart && !ignored.has(n) && !indented.has(n) && LIST_RE.test(raw) && (id ? blockIdOf(raw) === id : raw === wantRaw)
      ? [n]
      : []
  ));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1 && Number.isInteger(target?.line) && hits.includes(target.line) && lines[target.line] === wantRaw) return target.line;
  return -1;
}

/**
 * Re-indent a subtree's lines under `targetIndent` while preserving relative nesting levels.
 * @param {string[]} bodyLines
 * @param {{ srcBase?: number, targetIndent?: string, unit?: string, floorStep?: boolean, includeFirst?: boolean }} [opts]
 */
function rebaseSubtreeLines(bodyLines, { srcBase, targetIndent, unit = "\t", floorStep = false, includeFirst = false } = {}) {
  const firstChild = includeFirst ? bodyLines.find((l) => width(l) > srcBase) : bodyLines[0];
  const srcStep = firstChild && width(firstChild) > srcBase ? Math.max(1, width(firstChild) - srcBase) : 4;
  return bodyLines.map((line, idx) => {
    if (includeFirst && idx === 0) return `${targetIndent}${line.trim()}`;
    const w = width(line);
    let level = 0;
    if (floorStep) {
      level = Math.max(0, Math.floor((w - srcBase - 1) / 4));
    } else if (firstChild) {
      const refW = includeFirst ? srcBase : width(firstChild);
      level = w > refW ? Math.max(1, Math.round((w - refW) / srcStep)) : 0;
    }
    return `${targetIndent}${unit.repeat(level)}${line.trim()}`;
  });
}

// 拖到第 at 行会发生什么：
//   child 这一行是有字的列表项 → 默认挂成它的子块（不改动母块原文）
//   bind  按住 ⌥ 拖到列表项上 → 直接把会话绑到这一项自身
//   fill  空的列表项（「- 」「1. 」）→ 就在这一项写上会话
//   new   空行 → 在这儿新建一项
//   below 不是列表的一段文字 → 在它下面新建一项
// 把会话拖回已经记录它的那一项上：原位重绑（保留关键词与块号），不再新建子块；
// 若那一项还是没带项目前缀的自动标题，顺手换成带前缀的 autoTitle。
export function resolveSessionDrop(lines, at, { sid, below = false, direct = false, trackedId = "", plainTitle = "", project = "" }) {
  const drop = dropKind(lines, at, below, true);
  const target = drop?.kind === "bind" ? drop.line : -1;
  const targetBlock = blockIdOf(lines[target] || "");
  const ownsId = (id) => Boolean(id && (id === trackedId || (isDeckBlockId(id) && id.endsWith(`-${shortSessionId(sid)}`))));
  const sameSession = target >= 0 && (ownsId(targetBlock)
    || linkUnder(lines, target)?.sid === sid || ownedBySession(lines, sid) === target);
  const line = sameSession ? target : at;
  const task = splitTask(lines[target] || "");
  const retitleAuto = sameSession && Boolean(task?.auto && project) && stripInlineTitleMarkup(task.title) === plainTitle;
  const existingId = trackedId && uniqueTaskLine(lines, trackedId) >= 0 ? trackedId : "";
  const bindDirect = direct || sameSession;
  const blockId = (sameSession && targetBlock) || existingId || (bindDirect && !below && blockIdOf(lines[line])) || "";
  return { line, sameSession, retitleAuto, direct: bindDirect, blockId };
}

export function dropKind(lines, at, below = false, direct = false) {
  if (at < 0 || at >= lines.length) return null;
  const raw = lines[at];
  const itemKind = direct ? "bind" : "child";
  // 按住 ⌘ 拖：不绑到这一项，在它（连同子项）下面新建一项
  if (below) {
    if (/^\s*(?:#|```|~~~|\|)/.test(raw)) return null;
    const n = MARKER_RE.test(raw) ? markOwner(lines, at) : at;
    if (n < 0) return null;
    if (!raw.trim()) return { kind: "new", line: at };
    return { kind: "after", line: n };
  }
  if (MARKER_RE.test(raw)) {
    const n = markOwner(lines, at);
    return n >= 0 ? { kind: itemKind, line: n } : null;
  }
  if (EMPTY_ITEM_RE.test(raw)) return { kind: "fill", line: at };
  if (!raw.trim()) return { kind: "new", line: at };
  if (LIST_RE.test(raw)) return kwLine(raw) ? { kind: itemKind, line: at } : null;
  if (/^\s*(?:#|```|~~~|\||>|---)/.test(raw)) return null;   // 标题、代码块、表格、引用、分隔线上不放
  return { kind: "below", line: at };
}

// 一个任务的记录块里，直属（同一缩进）的记录行号
function recordBlock(lines, n) {
  const base = width(lines[n]);
  const indent = width(childIndent(lines, n));
  const out = [];
  for (let i = n + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (width(lines[i]) <= base) break;
    if (width(lines[i]) !== indent) continue;
    if (RECORD_LINE_RE.test(lines[i])) out.push(i);
  }
  return out;
}

// ⏱ 行统一排在本任务记录的最后：先 ❓、再 💬，最后 ⏱。
// 只挪 ⏱，其他记录行（包括多轮 ❓/💬 的配对）保持原顺序。
export function clocksLast(text) {
  const eol = detectEol(text);
  const norm = normalizeEol(text);
  const lines = norm.split("\n");
  const fenced = fencedLines(lines);
  for (const task of taskItems(norm).reverse()) {
    const n = task.line;
    if (fenced.has(n) || !lines[n]?.trim()) continue;   // 围栏里的示例不算任务
    const records = recordBlock(lines, n).filter((i) => !fenced.has(i) && !blockIdOf(lines[i]) && !hasDescendants(lines, i));
    const clocks = records.filter((i) => CLOCK_RE.test(lines[i]));
    const rest = records.filter((i) => !CLOCK_RE.test(lines[i]));
    if (!clocks.length || !rest.length) continue;
    const last = rest[rest.length - 1];
    if (clocks[0] > last) continue;   // 已经在最后
    const moved = clocks.map((i) => lines[i]);
    for (const i of [...clocks].sort((a, b) => b - a)) lines.splice(i, 1);
    const at = last - clocks.filter((i) => i < last).length;
    lines.splice(at + 1, 0, ...moved);
  }
  return lines.join(eol);
}

function blockSpan(lines, start) {
  return [start, subtreeLastLine(lines, start)];
}

// 把会话 s 绑到第 at 行（默认挂为它的子块，不改动母块原文；按住 ⌥ 则直接绑到这一项自身）。
// s = { sid, agent, title, state, since, until, dropKey, blockId, ensureBlockId, segs, tok }
// 返回 { text, line, kind, blockId, parentLine? } 或 { text, error }
export function bindInto(text, at, s, { below = false, direct = false, ensureBlockId: ensureIdOpt = false, rules = null } = {}) {
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  const target = dropKind(lines, at, below, direct);
  if (!target) return { text, error: t("这一行放不了会话：拖到列表项、空的列表项或空行上") };
  let n = target.line;
  let retainedLink = -1;
  if (target.kind === "child") {
    const [n0, n1] = blockSpan(lines, n);
    const short = shortSessionId(s.sid);
    for (let i = n0; i <= n1; i++) {
      const lk = parseLink(lines[i]);
      if (lk && lk.sid === s.sid) return { text, error: t("这一项已经绑着这个会话了") };
      const mk = /<!-- ad-(?:turn|summary(?:-pending)?):([A-Za-z0-9_-]+):\d+ -->/.exec(lines[i]);
      if (mk && (mk[1] === s.sid || mk[1] === short)) return { text, error: t("这一项已经绑着这个会话了") };
    }
  } else if (target.kind === "bind") {
    const had = linkUnder(lines, n);
    if (had && had.sid === s.sid && !s.retitleAuto) return { text, error: t("这一项已经绑着这个会话了") };
    if (had && had.sid !== s.sid) return { text, error: t("这一项已经绑着另一个会话；先删掉它下面的 🔗 行") };
    if (had && s.retitleAuto) retainedLink = had.line;
  }
  const r = resolveRecordRules(rules ? { recordRules: rules } : {});
  const want = kwForState(s.state);
  const since = s.since || "";
  const until = s.until || since;
  const title = resultText(s.title || "没起名的会话", 60);
  const autoTitle = String(s.autoTitle || "").trim() || summarizeAutoTitle(s.title || "没起名的会话", r.titleMax);
  const who = AGENTS[s.agent]?.short || s.agent;
  const rescuedChildren = [];
  let rescuedBlockId = s.blockId || "";
  let migratedHeader = "";
  let migratedBody = null;

  // 先查找同一会话已有的 🤖 自动记录块（必须在删除 🔗 之前，否则 ownedBySession 找不到仅靠 🔗 关联的项）
  const anchor = lines[n];
  const drop = (i) => { lines.splice(i, 1); if (i < n) n--; };
  const itemsBefore = taskItems(lines.join("\n"));
  const ownedLine = ownedBySession(lines, s.sid);
  const autoHit = (ownedLine >= 0 && itemsBefore.find((it) => it.line === ownedLine && it.body.startsWith(AUTO_MARK.trim())))
    || itemsBefore.find((it) => it.line !== n && it.body.startsWith(AUTO_MARK.trim())
      && ((s.blockId && it.blockId === s.blockId) || (s.dropKey && it.key === workKey(s.dropKey))));

  if (target.kind === "child" && autoHit && autoHit.line !== n && !(autoHit.line < n && n < subtreeEnd(lines, autoHit.line))) {
    const [h0, h1] = blockSpan(lines, autoHit.line);
    migratedHeader = lines[h0];
    migratedBody = lines.slice(h0 + 1, h1 + 1).filter((l) => l.trim());
    if (autoHit.blockId && !rescuedBlockId) rescuedBlockId = autoHit.blockId;
    for (let i = h1; i >= h0; i--) drop(i);
  }

  // 把这个会话在别处残留的 🔗 摘掉，并按原逻辑收掉单纯的自动记录项
  for (let i = lines.length - 1; i >= 0; i--) {
    const k = parseLink(lines[i]);
    if (k && k.sid === s.sid && i !== retainedLink) drop(i);
  }
  if (!migratedBody && (s.dropKey || s.blockId)) {
    const items = taskItems(lines.join("\n"));
    const hit = items.find((item) => item.line !== n && item.body.startsWith(AUTO_MARK.trim()) && ((s.blockId && item.blockId === s.blockId) || (s.dropKey && item.key === workKey(s.dropKey))));
    if (hit) {
      const base = width(lines[hit.line]);
      let end = hit.line, own = true;
      for (let i = hit.line + 1; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        if (width(lines[i]) <= base) break;
        if (!MARKER_RE.test(lines[i]) && !/^\s*[-*+]\s+(?:TODO|todo)\s+🤖/.test(lines[i])) own = false;
        end = i;
      }
      if (own) {
        if (hit.blockId && !rescuedBlockId) rescuedBlockId = hit.blockId;
        for (let i = hit.line + 1; i <= end; i++) {
          const cl = lines[i].replace(/^\s+/, "");
          if (cl && !/^[-*+]\s+(?:🔗|⏱)/.test(cl)) rescuedChildren.push(cl);
        }
        for (let i = end; i >= hit.line; i--) drop(i);
      }
    }
  }
  if (lines[n] !== anchor) {
    const back = lines.indexOf(anchor);
    if (back < 0) return { text, error: t("笔记在拖的时候变了，再拖一次") };
    n = back;
  }

  const maybeAddBlockId = (lineStr) => {
    const existing = blockIdOf(lineStr);
    if (existing) return { line: lineStr, blockId: existing };
    if (s.ensureBlockId || ensureIdOpt || rescuedBlockId) {
      const slotFree = (id) => id && !lines.some((line) => blockIdOf(line) === id);
      const sessionId = makeBlockId(s.sid, s.agent);
      const id = [rescuedBlockId, sessionId].find(slotFree);
      return ensureBlockId(lineStr, id);
    }
    return { line: lineStr, blockId: "" };
  };

  if (target.kind === "child") {
    const ind = childIndent(lines, n);
    const unit = ind.includes("\t") ? "\t" : " ".repeat(Math.max(2, width(ind) - width(lines[n])));
    const grandInd = ind + unit;
    const [, nEnd] = blockSpan(lines, n);
    const insertAt = nEnd + 1;
    if (migratedBody !== null) {
      const hp = splitTask(migratedHeader);
      const keptBlockId = (hp && hp.blockId) || rescuedBlockId;
      const lockedKw = hp?.kw && (DONE_KWS.includes(hp.kw) || hp.kw === "PAUSED" || hp.kw === "SUSPENDED" || hp.kw === "WAITING" || hp.kw === "WAIT");
      const keptKw = lockedKw ? hp.kw : want;
      const rawTitle = hp?.title || "";
      const unbold = rawTitle ? rawTitle.replace(/^\*\*([^*]+)\*\*$/, "$1") : autoTitle;
      const eb = maybeAddBlockId(formatAutoTaskLine({
        prefix: `${ind}- `,
        kw: keptKw,
        start: hp?.since || since,
        end: hp?.until || until || hp?.since || since,
        title: unbold,
        preserveTitle: Boolean(rawTitle),
        boldTitle: false,
        showTimeRange: r.showTimeRange,
        blockId: keptBlockId,
      }));
      const rebasedBody = rebaseSubtreeLines(migratedBody, {
        srcBase: width(migratedHeader),
        targetIndent: grandInd,
        unit,
      });
      if (!rebasedBody.some((l) => parseLink(l)?.sid === s.sid)) {
        rebasedBody.unshift(linkLine(grandInd, s.agent, title, s.sid));
      }
      if (!r.showTimeRange && s.segs?.length && !rebasedBody.some((l) => CLOCK_RE.test(l))) {
        rebasedBody.push(clockLine(grandInd, s.segs, who, s.tok || 0, true));
      }
      lines.splice(insertAt, 0, eb.line, ...rebasedBody);
      return { text: lines.join(eol), line: insertAt, parentLine: n, kind: "child", blockId: eb.blockId };
    }
    const eb = maybeAddBlockId(formatAutoTaskLine({
      prefix: `${ind}- `,
      kw: want,
      start: since,
      end: until,
      title: autoTitle,
      boldTitle: false,
      showTimeRange: r.showTimeRange,
    }));
    const children = [linkLine(grandInd, s.agent, title, s.sid)];
    if (!r.showTimeRange && s.segs?.length) {
      children.push(clockLine(grandInd, s.segs, who, s.tok || 0, true));
    }
    lines.splice(insertAt, 0, eb.line, ...children);
    return { text: lines.join(eol), line: insertAt, parentLine: n, kind: "child", blockId: eb.blockId };
  }

  if (target.kind === "bind") {
    const p = splitTask(lines[n]);
    const nextKw = s.preserveKeyword && p?.kw ? p.kw : want;
    if (p?.auto && p.title && s.retitleAuto && s.autoTitle) {
      const raw = lines[n];
      const limit = p.blockId ? raw.lastIndexOf(`^${p.blockId}`) - p.title.length : raw.length;
      const at = raw.lastIndexOf(p.title, limit);
      const nextTitle = r.boldTitle ? boldAutoTitle(s.autoTitle) : s.autoTitle;
      if (at >= 0) lines[n] = raw.slice(0, at) + nextTitle + raw.slice(at + p.title.length);
    } else if (p && !p.cb && (!p.kw || OPEN_KWS.includes(p.kw) || p.kw === "DOING" || AGENT_KW_RE.test(p.kw))) {
      lines[n] = formatSessionTaskLine(p, { kw: nextKw, start: p.since || since, end: p.until || until || p.since || since, showTimeRange: r.showTimeRange });
    }
    const eb = maybeAddBlockId(lines[n]);
    lines[n] = eb.line;
    const ind = childIndent(lines, n);
    const toInsert = linkUnder(lines, n)?.sid === s.sid ? [] : [linkLine(ind, s.agent, title, s.sid)];
    const existingChildText = lines.slice(n + 1, n + 15).join("\n");
    for (const rc of rescuedChildren) {
      if (!existingChildText.includes(rc)) toInsert.push(`${ind}${rc}`);
    }
    if (!r.showTimeRange && s.segs?.length) {
      const [, spanEnd] = blockSpan(lines, n);
      const hasOwnClock = lines.slice(n + 1, spanEnd + 1).some((l) => isAgentClockLine(l, who));
      if (!hasOwnClock) toInsert.push(clockLine(ind, s.segs, who, s.tok || 0, true));
    }
    lines.splice(n + 1, 0, ...toInsert);
    return { text: lines.join(eol), line: n, kind: "bind", blockId: eb.blockId };
  }

  let prefix;
  if (target.kind === "after") {
    // 和这一项同级，接在它的子项后面；有序列表接着编号
    const end = subtreeLastLine(lines, n);
    const pm = /^(\s*)([-*+]|(\d+)([.)]))\s+/.exec(lines[n]);
    prefix = !pm ? "- " : pm[3] ? `${pm[1]}${+pm[3] + 1}${pm[4]} ` : `${pm[1]}${pm[2]} `;
    const eb = maybeAddBlockId(formatAutoTaskLine({ prefix, kw: want, start: since, end: until, title: autoTitle, boldTitle: r.boldTitle, showTimeRange: r.showTimeRange }));
    const item = eb.line;
    const lead = (/^\s*/.exec(item) || [""])[0];
    const ind = lead + (lead && !lead.includes("\t") ? "    " : "\t");
    const extraClock = !r.showTimeRange && s.segs?.length ? [clockLine(ind, s.segs, who, s.tok || 0, true)] : [];
    lines.splice(end + 1, 0, item, linkLine(ind, s.agent, title, s.sid), ...rescuedChildren.map((rc) => `${ind}${rc}`), ...extraClock);
    return { text: lines.join(eol), line: end + 1, kind: "after", blockId: eb.blockId };
  }
  if (target.kind === "fill") prefix = EMPTY_ITEM_RE.exec(lines[n])[1] + " ";
  else {
    // 空行 / 段落：照着上面最近那一项的缩进和列表符号接着写；上面没有列表就用「- 」
    let prev = -1;
    for (let i = (target.kind === "below" ? n : n - 1); i >= 0; i--) { if (lines[i].trim()) { prev = i; break; } }
    const pm = prev >= 0 ? /^(\s*)([-*+]|(\d+)([.)]))\s+/.exec(lines[prev]) : null;
    prefix = !pm || MARKER_RE.test(lines[prev]) ? (pm ? (/^\s*/.exec(lines[markOwner(lines, prev)] || "") || [""])[0] + "- " : "- ")
      : pm[3] ? `${pm[1]}${+pm[3] + 1}${pm[4]} ` : `${pm[1]}${pm[2]} `;
  }
  const eb = maybeAddBlockId(formatAutoTaskLine({ prefix, kw: want, start: since, end: until, title: autoTitle, boldTitle: r.boldTitle, showTimeRange: r.showTimeRange }));
  const item = eb.line;
  if (target.kind === "below") { lines.splice(n + 1, 0, item); n = n + 1; }
  else if (target.kind === "new" && lines[n + 1] && lines[n + 1].trim() && !LIST_RE.test(lines[n + 1])) lines.splice(n, 0, item);   // 空行下面紧接一段文字：空行留着，不然那段会变成这一项的续行
  else lines[n] = item;
  const lead = (/^\s*/.exec(item) || [""])[0];
  const ind = lead + (lead && !lead.includes("\t") ? "    " : "\t");
  const extraClock = !r.showTimeRange && s.segs?.length ? [clockLine(ind, s.segs, who, s.tok || 0, true)] : [];
  lines.splice(n + 1, 0, linkLine(ind, s.agent, title, s.sid), ...rescuedChildren.map((rc) => `${ind}${rc}`), ...extraClock);
  return { text: lines.join(eol), line: n, kind: target.kind, blockId: eb.blockId };
}

// 把笔记里的第 srcLine 条任务整块挂为第 dstLine 条任务的子块：双方原文与块号均不改写。
export function nestTask(text, srcLine, dstLine) {
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  if (srcLine === dstLine || srcLine < 0 || dstLine < 0 || srcLine >= lines.length || dstLine >= lines.length) {
    return { text, error: t("请选择两条不同的任务行") };
  }
  if (MARKER_RE.test(lines[srcLine])) srcLine = markOwner(lines, srcLine);
  if (MARKER_RE.test(lines[dstLine])) dstLine = markOwner(lines, dstLine);
  if (srcLine < 0 || dstLine < 0 || srcLine === dstLine) return { text, error: t("这两行本身已经在同一个任务条目下了") };
  if (!LIST_RE.test(lines[srcLine]) || !LIST_RE.test(lines[dstLine]) || !kwLine(lines[srcLine]) || !kwLine(lines[dstLine])) {
    return { text, error: t("只能把任务列表项挂到另一条任务列表项下") };
  }
  const [s0, s1] = blockSpan(lines, srcLine);
  const [d0, d1] = blockSpan(lines, dstLine);
  if (d0 >= s0 && d0 <= s1) return { text, error: t("父子任务不能互相挂载") };
  if (s0 > d0 && s0 <= d1 && markOwner(lines, s0) === d0) {
    return { text, error: t("这一项已经是它的子块了") };
  }
  const dstInd = childIndent(lines, d0);
  const unit = dstInd.includes("\t") ? "\t" : " ".repeat(Math.max(2, width(dstInd) - width(lines[d0])));
  const chunk = lines.slice(s0, s1 + 1).filter((l) => l.trim());
  const rebased = rebaseSubtreeLines(chunk, {
    srcBase: width(chunk[0]),
    targetIndent: dstInd,
    unit,
    includeFirst: true,
  });
  let newDstLine = d0;
  let insertAt = d1 + 1;
  if (s0 < d0) {
    lines.splice(insertAt, 0, ...rebased);
    lines.splice(s0, s1 - s0 + 1);
    const removed = s1 - s0 + 1;
    newDstLine = d0 - removed;
    insertAt -= removed;
  } else {
    lines.splice(s0, s1 - s0 + 1);
    lines.splice(insertAt, 0, ...rebased);
  }
  const ks = kwLine(rebased[0]);
  const kd = kwLine(lines[newDstLine]);
  return {
    text: lines.join(eol),
    line: insertAt,
    parentLine: newDstLine,
    blockId: blockIdOf(rebased[0]),
    body: ks ? ks.body : rebased[0].trim(),
    key: ks ? workKey(ks.body) : "",
    dstBody: kd ? kd.body : lines[newDstLine].trim(),
  };
}

// 把日记里的两个任务条目（比如一条 🤖 Agent 自动记的、一条人自己写的，或者任意两条）绑定/混合成一条：
//   · 保留人写的标题（如果两条都是人写的或都是 🤖，保留目标行 dstLine 的标题）
//   · 继承活跃状态词（DOING / TOREVIEW 等）与最早的开始时间
//   · 合并两条下面的所有子项（🔗、⏱、💬、❓、📋、子待办），去重并保留/补齐 ^xxxxx 块 ID
export function mergeTasks(text, srcLine, dstLine, { preferId = "", showTimeRange = DEFAULT_RECORD_RULES.showTimeRange } = {}) {
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  if (srcLine === dstLine || srcLine < 0 || dstLine < 0 || srcLine >= lines.length || dstLine >= lines.length) {
    return { text, error: t("请选择两条不同的任务行") };
  }
  if (MARKER_RE.test(lines[srcLine])) srcLine = markOwner(lines, srcLine);
  if (MARKER_RE.test(lines[dstLine])) dstLine = markOwner(lines, dstLine);
  if (srcLine < 0 || dstLine < 0 || srcLine === dstLine) return { text, error: t("这两行本身已经在同一个任务条目下了") };

  const ps = splitTask(lines[srcLine]);
  const pd = splitTask(lines[dstLine]);
  const ks = kwLine(lines[srcLine]);
  const kd = kwLine(lines[dstLine]);
  if (!ps || !pd || !ks || !kd) return { text, error: t("只能把任务列表项合并到另一条任务列表项上") };

  const [s0, s1] = blockSpan(lines, srcLine);
  const [d0, d1] = blockSpan(lines, dstLine);
  if ((s0 >= d0 && s0 <= d1) || (d0 >= s0 && d0 <= s1)) {
    return { text, error: t("父子任务不能直接互相合并") };
  }

  // 决定保留哪个标题：人写的优先于 🤖 自动记的；同类型则保留目标行 dstLine
  const srcIsAuto = ks.body.startsWith(AUTO_MARK.trim());
  const dstIsAuto = kd.body.startsWith(AUTO_MARK.trim());
  const keptBody = (dstIsAuto && !srcIsAuto) ? ks.body : kd.body;

  // 决定保留哪个状态关键词与开始时间
  const isLiveKw = (kw) => kw === "DOING" || AGENT_KW_RE.test(kw || "");
  const mergedKw = isLiveKw(ps.kw) ? ps.kw : isLiveKw(pd.kw) ? pd.kw : (pd.kw || ps.kw || "DOING");
  const mergedSince = (ps.since && pd.since) ? (ps.since < pd.since ? ps.since : pd.since) : (pd.since || ps.since || "");
  const mergedUntil = (ps.until && pd.until) ? (ps.until > pd.until ? ps.until : pd.until) : (pd.until || ps.until || mergedSince);

  // 决定保留哪个 ^xxxxx 块 ID
  const blockId = pd.blockId || ps.blockId || preferId || makeBlockId(keptBody);
  const keptIsAuto = keptBody.startsWith(AUTO_MARK.trim());
  const headerRaw = keptIsAuto
    ? formatAutoTaskLine({ prefix: pd.prefix, kw: mergedKw, start: mergedSince, end: mergedUntil, title: pd.title, preserveTitle: true, showTimeRange })
    : formatSessionTaskLine({ prefix: pd.prefix, rest: keptBody, since: pd.since || "", until: pd.until || "" }, { kw: mergedKw, start: mergedSince, end: mergedUntil, showTimeRange });
  const { line: mergedHeader } = ensureBlockId(headerRaw, blockId);

  // 收集并合并两边子项（按目标行的子缩进重排，去重）
  const dstBase = width(lines[dstLine]);
  const srcBase = width(lines[srcLine]);
  const ind = childIndent(lines, dstLine);
  const dstKids = rebaseSubtreeLines(lines.slice(d0 + 1, d1 + 1).filter((l) => l.trim()), {
    srcBase: dstBase, targetIndent: ind, unit: "\t", floorStep: true,
  });
  const srcKids = rebaseSubtreeLines(lines.slice(s0 + 1, s1 + 1).filter((l) => l.trim()), {
    srcBase: srcBase, targetIndent: ind, unit: "\t", floorStep: true,
  });

  const mergedKids = [...dstKids];
  const seenLinks = new Set(dstKids.map((l) => parseLink(l)?.sid).filter(Boolean));
  const seenText = new Set(dstKids.map((l) => l.trim()));
  for (const k of srcKids) {
    const lk = parseLink(k);
    if (lk && lk.sid) {
      if (seenLinks.has(lk.sid)) continue;
      seenLinks.add(lk.sid);
      mergedKids.unshift(k);
      continue;
    }
    if (CLOCK_RE.test(k) && isAgentClockLine(k)) {
      const idx = mergedKids.findIndex((x) => CLOCK_RE.test(x) && isAgentClockLine(x));
      if (idx >= 0) {
        if (k.length > mergedKids[idx].length) mergedKids[idx] = k;
        continue;
      }
    }
    if (!seenText.has(k.trim())) {
      seenText.add(k.trim());
      mergedKids.push(k);
    }
  }

  const replacement = [mergedHeader, ...mergedKids];
  let newDstLine = d0;
  if (s0 < d0) {
    lines.splice(d0, d1 - d0 + 1, ...replacement);
    lines.splice(s0, s1 - s0 + 1);
    newDstLine = d0 - (s1 - s0 + 1);
  } else {
    lines.splice(s0, s1 - s0 + 1);
    lines.splice(d0, d1 - d0 + 1, ...replacement);
    newDstLine = d0;
  }

  return {
    text: lines.join(eol),
    line: newDstLine,
    blockId,
    key: workKey(keptBody),
    mergedBody: keptBody,
    srcKey: workKey(ks.body),
    dstKey: workKey(kd.body),
    srcBlockId: ps.blockId || "",
    dstBlockId: pd.blockId || "",
  };
}
