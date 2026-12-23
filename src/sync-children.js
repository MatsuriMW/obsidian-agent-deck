// Agent Deck — 会话回写子块同步器（桌面端派生子会话、子代理 subagent 与 side chat）.
//
// 从 JournalSync 拆出的独立子树编排模块：
//   · spawnAll / spawnInto：桌面版派生出的子会话挂为缩进子块并绑定 🔗
//   · subsIntoAll / subsInto：会话派出的子代理写成子块，结束时转为 DONE/FAILED/CANCELLED + ⏱ + 💬
//   · sides / sideInto：运行中的 side chat 写成子块，进程退出后转为 DONE + ⏱

import { dayKey, dayKeyToday, dayMinute, fmtClock, fmtTok, resolveRecordRules } from "./constants.js";
import * as J from "./journal.js";
import { detectEol, normalizeEol, splitLines } from "./infra/platform.js";

export function scanLinkOwnerKids(lines, sid) {
  const fenced = J.fencedLines(lines);
  const at = lines.findIndex((l, i) => !fenced.has(i) && J.parseLink(l)?.sid === sid);
  const n = at < 0 ? -1 : J.ownersOf(lines, fenced)[at];
  if (n < 0) return null;
  const base = J.width(lines[n]);
  const kidW = J.width(lines[at]);
  const kidInd = (/^\s*/.exec(lines[at]) || [""])[0];
  const unit = kidInd.includes("\t") ? "\t" : " ".repeat(Math.max(2, kidW - base));
  const end = J.subtreeLastLine(lines, n);
  const kids = [];
  for (let i = n + 1; i <= end; i++) {
    if (fenced.has(i) || J.width(lines[i]) !== kidW || !J.LIST_RE.test(lines[i])) continue;
    if (/^\s*[-*+]\s+(?:🔗|⏱|💬|(?:第\d+轮|Round\s+\d+)[：:]|🤖\s*(?:子代理|side chat))/.test(lines[i])) continue;
    kids.push(i);
  }
  return { at, n, base, kidW, kidInd, unit, end, kids };
}

export function syncSpawnInto(sync, text, sid) {
  const { usage, cfg } = sync;
  const me = usage.deskBySid.get(sid);
  if (!me || !text.includes(sid)) return text;
  const today = dayKeyToday(cfg);
  const spawned = [...usage.deskBySid.values()]
    .filter((d) => d.parentSid === sid && (dayKey(d.created, cfg) === today || dayKey(d.active, cfg) === today))
    .sort((a, b) => a.created - b.created);
  if (!spawned.length) return text;
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  const step = () => {
    const todo = spawned.filter((d) => !lines.some((l) => { const k = J.parseLink(l); return k && k.sid === d.sid; }));
    if (!todo.length) return false;
    const scope = scanLinkOwnerKids(lines, sid);
    if (!scope) return false;
    const { kidInd, unit, end, kids } = scope;
    const d = todo[0];
    const name = String(d.title || "").trim() || "没起名的会话";
    const mine = kids.find((i) => {
      const kl = J.kwLine(lines[i]);
      return kl && !J.DONE_KWS.includes(kl.kw) && !J.linkUnder(lines, i) && !J.kidUnder(lines, i) && J.kidMatch(kl.body, name);
    });
    if (mine != null) {
      const c2 = J.childMark(lines, mine, () => ({}));
      const ind = c2 ? (/^\s*/.exec(lines[c2.line]) || [""])[0] : (/^\s*/.exec(lines[mine]) || [""])[0] + unit;
      const pt = J.splitTask(lines[mine]);
      const showTimeRange = resolveRecordRules(cfg).showTimeRange;
      if (pt && !pt.cb && (J.OPEN_KWS.includes(pt.kw || "") || (!pt.kw && J.hasDescendants(lines, mine)))) {
        lines[mine] = J.formatSessionTaskLine(pt, { kw: "DOING", showTimeRange });
      }
      lines.splice(mine + 1, 0, J.linkLine(ind, "claude", name, d.sid));
      return true;
    }
    lines.splice(end + 1, 0,
      J.formatAutoTaskLine({
        prefix: `${kidInd}- `,
        kw: "DOING",
        start: fmtClock(d.created),
        end: fmtClock(d.active || d.created),
        title: J.summarizeAutoTitle(name),
        boldTitle: false,
        showTimeRange: resolveRecordRules(cfg).showTimeRange,
      }),
      J.linkLine(kidInd + unit, "claude", name, d.sid));
    return true;
  };
  let changed = false;
  for (let i = 0; i < 40 && step(); i++) changed = true;
  return changed ? lines.join(eol) : text;
}

export function syncSpawnAll(sync, text) {
  const desk = sync.usage.deskBySid;
  if (!desk || !desk.size || !text.includes("🔗")) return text;
  const q = [], seen = new Set();
  const scan = (t) => {
    for (const line of splitLines(t)) {
      const k = J.parseLink(line);
      if (k && !seen.has(k.sid)) { seen.add(k.sid); q.push(k.sid); }
    }
  };
  scan(text);
  for (let i = 0; i < q.length && i < 200; i++) {
    const next = sync.spawnInto(text, q[i]);
    if (next !== text) { text = next; scan(text); }
  }
  return text;
}

export function resolveKidState(r, parentWait, parentArchived = false) {
  const quiet = (Date.now() - (r.at || r.start || 0)) / 60e3;
  if (r.state === "done") return { st: "done", kw: "DONE" };
  if (r.state === "fail" || r.state === "error") return { st: "fail", kw: r.state === "error" || r.end === "failed" ? "FAILED" : "CANCELLED" };
  if (parentArchived) return { st: "done", kw: "DONE" };
  if (quiet <= 5) return { st: "run", kw: "DOING" };
  if (!r.bg && parentWait) return { st: "fail", kw: "CANCELLED" };
  return { st: "quiet", kw: "DOING" };
}

export function sumKidTokens(r) {
  return [...(r.tok || new Map()).values()].reduce((n, v) => n + v, 0);
}

export function formatFinishedKidLines(cfg, indent, r) {
  const tok = sumKidTokens(r);
  const min = Math.max(1, Math.round(((r.at || r.start) - r.start) / 60e3));
  const out = [`${indent}- ⏱ ${fmtClock(r.start)}–${fmtClock(r.at || r.start)} · 共 ${J.durTag(min)}${tok ? ` · ${fmtTok(tok)} tok` : ""} · 子代理 \`${r.id.slice(0, 8)}\``];
  const said = String(r.last || "").trim();
  if (said) out.push(`${indent}- 💬 ${J.summaryText(said, cfg.resultMax || 200)}`);
  return out;
}

export function syncSubsInto(sync, text, sid) {
  const { usage, cfg } = sync;
  const parent = usage.meta.get(sid) || {};
  const parentWait = parent.state !== "run";
  const parentArchived = sync.archived(sid);
  const today = dayKeyToday(cfg);
  const subs = usage.subsOf(sid).filter((r) => (r.desc || r.type) && dayKey(r.start, cfg) === today);
  if (!subs.length) return text;
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  const step = () => {
    const scope = scanLinkOwnerKids(lines, sid);
    if (!scope) return false;
    const { kidInd, unit, end, kids } = scope;
    const known = new Map(), claimed = new Set();
    for (const k of kids) {
      const mark = J.childMark(lines, k, (l) => { const id = J.kidIdent(l); return id && id.kind === "sub" ? id : null; });
      if (mark) { known.set(String(mark.id), { block: k, mark: mark.line, open: !!mark.open }); claimed.add(k); }
    }
    const showTimeRange = resolveRecordRules(cfg).showTimeRange;
    const setKw = (k, kw, time, startTime = "") => {
      const pt = J.splitTask(lines[k]);
      if (!pt) return;
      lines[k] = pt.auto
        ? J.formatAutoTaskLine({ prefix: pt.prefix, kw, start: startTime || pt.since || time, end: time || pt.until || pt.since, title: pt.title, preserveTitle: true, showTimeRange, blockId: pt.blockId })
        : J.formatSessionTaskLine(pt, { kw, start: startTime || pt.since || time, end: time || pt.until || pt.since, showTimeRange });
    };
    for (const r of subs) {
      const id = r.id.slice(0, 8), k = sync.kidState(r, parentWait, parentArchived), over = k.st === "done" || k.st === "fail";
      const had = known.get(id);
      if (had) {
        if (!had.open) continue;
        if (over) {
          const ind = (/^\s*/.exec(lines[had.block]) || [""])[0];
          setKw(had.block, k.kw, fmtClock(r.at || r.start), fmtClock(r.start));
          const mark = J.parseKid(lines[had.mark]);
          const tok = sync.kidTok(r);
          if (mark) lines[had.mark] = `${ind}\t- ⏱ ${fmtClock(r.start)}–${fmtClock(r.at || r.start)} · 共 ${J.durTag(Math.max(1, Math.round(((r.at || r.start) - r.start) / 60e3)))}${tok ? ` · ${fmtTok(tok)} tok` : ""} · 子代理 \`${id}\``;
          const said = String(r.last || "").trim();
          if (said) lines.splice(had.mark + 1, 0, `${ind}\t- 💬 ${J.summaryText(said, cfg.resultMax || 200)}`);
          return true;
        }
        continue;
      }
      const mine = kids.find((i) => {
        if (claimed.has(i)) return false;
        const kl = J.kwLine(lines[i]);
        return kl && !J.DONE_KWS.includes(kl.kw) && !J.linkUnder(lines, i) && J.kidMatch(kl.body, r.desc || r.type);
      });
      if (mine != null) {
        claimed.add(mine);
        const ind = (/^\s*/.exec(lines[mine]) || [""])[0];
        if (over) {
          setKw(mine, k.kw, fmtClock(r.at || r.start), fmtClock(r.start));
          lines.splice(mine + 1, 0, ...sync.finishKid(ind, r));
        } else {
          const pt = J.splitTask(lines[mine]);
          setKw(mine, "DOING", pt && pt.kw === "DOING" && pt.since ? pt.since : fmtClock(r.start), fmtClock(r.start));
          lines.splice(mine + 1, 0, `${ind}\t- 🔗 子代理 \`${id}\``);
        }
        return true;
      }
      const name = J.summarizeAutoTitle(r.desc || r.type || "subagent");
      if (over) {
        lines.splice(end + 1, 0, J.formatAutoTaskLine({ prefix: `${kidInd}- `, kw: k.kw, start: fmtClock(r.start), end: fmtClock(r.at || r.start), title: name, boldTitle: false, showTimeRange }), ...sync.finishKid(kidInd + unit, r));
      } else {
        lines.splice(end + 1, 0, J.formatAutoTaskLine({ prefix: `${kidInd}- `, kw: "DOING", start: fmtClock(r.start), end: fmtClock(r.at || r.start), title: name, boldTitle: false, showTimeRange }), `${kidInd}${unit}- 🔗 子代理 \`${id}\``);
      }
      return true;
    }
    return false;
  };
  let changed = false;
  for (let i = 0; i < 40 && step(); i++) changed = true;
  return changed ? lines.join(eol) : text;
}

export function syncSubsIntoAll(sync, text) {
  if (!sync.usage.subs || !sync.usage.subs.size || !text.includes("🔗")) return text;
  const sids = [];
  for (const line of text.split(/\r?\n/)) {
    const k = J.parseLink(line);
    if (k && sync.usage.subs.has(k.sid)) sids.push(k.sid);
  }
  for (const sid of sids) text = sync.subsInto(text, sid);
  return text;
}

export function syncSideInto(sync, text, sid) {
  const { usage, cfg } = sync;
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  const scope = scanLinkOwnerKids(lines, sid);
  if (!scope) return text;
  let { end } = scope;
  const { kidInd, unit, kids } = scope;
  const known = new Map();
  for (const i of kids) {
    const mark = J.kidUnder(lines, i);
    if (mark && mark.kind === "side") known.set(String(mark.id), { block: i, mark: mark.line, ...mark });
  }
  const showTimeRange = resolveRecordRules(cfg).showTimeRange;
  const open = (usage.sideChats.get(sid) || []).map((s) => String(s.pid));
  let changed = false;
  for (const s of usage.sideChats.get(sid) || []) {
    if (known.has(String(s.pid))) continue;
    const min = dayMinute(s.since || Date.now(), cfg);
    lines.splice(end + 1, 0,
      J.formatAutoTaskLine({ prefix: `${kidInd}- `, kw: "DOING", start: J.clock(min), end: J.clock(min), title: "side chat", boldTitle: false, showTimeRange }),
      `${kidInd}${unit}- 🔗 side chat \`pid ${s.pid}\``);
    changed = true;
    end += 2;
  }
  for (const c of known.values()) {
    if (open.includes(String(c.id))) continue;
    const cur = J.splitTask(lines[c.block]);
    const from = cur && cur.since ? cur.since : null;
    const nowMin = dayMinute(Date.now(), cfg);
    let mins = 1;
    if (from) {
      const [h, m] = from.split(":").map(Number);
      let start = h * 60 + m - J.dayOffset();
      if (start < 0) start += 1440;
      if (start > nowMin) start -= 1440;
      mins = Math.max(1, nowMin - start);
    }
    const startStr = from || J.clock(nowMin - mins);
    const endStr = J.clock(nowMin);
    lines[c.block] = cur && cur.auto
      ? J.formatAutoTaskLine({ prefix: cur.prefix, kw: "DONE", start: startStr, end: endStr, title: cur.title, preserveTitle: true, showTimeRange, blockId: cur.blockId })
      : `${cur ? cur.prefix : ""}DONE ${showTimeRange ? endStr + " " : ""}${cur ? cur.rest : "side chat"}`.trimEnd();
    lines[c.mark] = `${kidInd}${unit}- ⏱ ${startStr}–${endStr} · 共 ${J.durTag(mins)} · side chat \`pid ${c.id}\``;
    changed = true;
  }
  return changed ? lines.join(eol) : text;
}

export function syncSides(sync, text) {
  if (!sync.usage.sideChats) return text;
  const sids = new Set(sync.usage.sideChats.keys());
  for (const line of splitLines(text)) {
    const k = J.parseLink(line);
    if (k) sids.add(k.sid);
  }
  for (const sid of sids) if (text.includes(sid)) text = sync.sideInto(text, sid);
  return text;
}
