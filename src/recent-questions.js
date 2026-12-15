// Recent user questions & /btw side-Q&A feed exposed via plugin.api.getRecentQuestions().

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { MEMORY_BTW_FEED_FILE, MEMORY_DIR_DEFAULT } from "./memory-store.js";
import { normalizeMultiline, parseBtwPrompt } from "./prompt-text.js";
import { redactSecrets } from "./security.js";
import { sessionProjectName } from "./session-paths.js";
import { resolveSessionDisplayTitle } from "./session-title-core.js";
import { resolveEffectiveDayCutoff } from "./spiral-compat.js";

const GENERIC_SECRET_RE = /((?:password|passwd|secret|token|api_?key)\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{16,}/gi;
const BTW_FEED_THROTTLE_MS = 60_000;

function normKey(text) {
  return String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function scrubAndClip(text, maxLen, { singleLine = false } = {}) {
  let out = redactSecrets(String(text || "")).replace(GENERIC_SECRET_RE, "$1[REDACTED]");
  if (singleLine) {
    out = out.replace(/\s+/g, " ").trim();
    return maxLen > 0 && out.length > maxLen ? `${out.slice(0, maxLen - 3)}...` : out;
  }
  return normalizeMultiline(out, maxLen);
}

function resolveParentTitle(usage, parentSid, autoTitles = null) {
  const sid = String(parentSid || "").trim();
  if (!sid || !usage) return "";
  const m = usage.meta?.get?.(sid);
  const firstAsk = String(m?.rounds?.[0]?.ask || "").split(/\r?\n/)[0] || m?.text || "";
  const metaForTitle = m ? { ...m, ...(firstAsk ? { text: firstAsk } : {}) } : null;
  const raw = resolveSessionDisplayTitle({ sid, ...(firstAsk ? { text: firstAsk } : {}) }, {
    usage,
    meta: metaForTitle,
    autoTitles,
    fallbackPrompt: firstAsk,
    max: 80,
    preferUsage: true,
  });
  return scrubAndClip(raw, 80, { singleLine: true });
}

function bizDateOf(ts, cutoffHours) {
  if (!ts || !Number.isFinite(ts)) return "";
  const dt = new Date(ts - cutoffHours * 3600000);
  if (!Number.isFinite(dt.getTime())) return "";
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function bizWindowStartMs(now, days, cutoffHours) {
  const shifted = new Date(now - cutoffHours * 3600000);
  const n = Math.max(1, Number(days) || 1);
  const start = new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate() - (n - 1), 0, 0, 0, 0);
  return start.getTime() + cutoffHours * 3600000;
}

function clientPrefixOf(agent) {
  return agent === "antigravity" ? "agy" : String(agent || "agent");
}

function buildFileRoundsMap(usage) {
  const bySid = new Map();
  for (const fc of usage?.files?.values?.() || []) {
    if (fc.roundsBySid instanceof Map) {
      for (const [sid, bucket] of fc.roundsBySid) {
        if (bucket?.list?.length && !bySid.has(sid)) bySid.set(sid, bucket.list);
      }
    }
    if (fc.sid && fc.rounds?.list?.length && !bySid.has(fc.sid)) {
      bySid.set(fc.sid, fc.rounds.list);
    }
  }
  return bySid;
}

function resolveProjectLabel(usage, meta) {
  const direct = sessionProjectName(meta?.cwd || "");
  if (direct) return direct;
  const parentInfo = typeof usage?._resolveParentInfo === "function" ? usage._resolveParentInfo(meta) : null;
  if (parentInfo?.parentCwd) return sessionProjectName(parentInfo.parentCwd) || "";
  return "";
}

function claudeHistoryPaths(homeDir) {
  const base = homeDir || os.homedir();
  const paths = [];
  const envDirs = String(process.env.CLAUDE_CONFIG_DIR || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const d of envDirs) paths.push(path.join(d, "history.jsonl"));
  paths.push(path.join(base, ".claude", "history.jsonl"));
  paths.push(path.join(base, ".config", "claude", "history.jsonl"));
  return [...new Set(paths)];
}

async function readClaudeHistoryBtw(sinceMs, cutoffHours, homeDir) {
  const out = [];
  for (const hp of claudeHistoryPaths(homeDir)) {
    let raw = "";
    try {
      const st = await fs.promises.stat(hp);
      if (!st.isFile() || st.mtimeMs < sinceMs) continue;
      raw = await fs.promises.readFile(hp, "utf8");
    } catch { continue; }
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !/\/btw/i.test(line)) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      const ts = Number(obj?.timestamp || 0);
      if (!ts || ts < sinceMs) continue;
      const btw = parseBtwPrompt(obj?.display);
      if (!btw.isBtw || !btw.text) continue;
      const sid = String(obj?.sessionId || obj?.session_id || "").trim();
      const ask = scrubAndClip(btw.text, 1200);
      if (!ask) continue;
      out.push({
        agent: "claude",
        client: "claude",
        sid,
        parentSid: "",
        round: 1,
        at: ts,
        date: bizDateOf(ts, cutoffHours),
        project: sessionProjectName(obj?.project || ""),
        ask,
        said: "",
        isBtw: true,
        isSideQuestion: true,
        btwOrigin: "claude-history",
        src: sid ? `claude:${sid}#H${i + 1}` : `claude:history#H${i + 1}`,
      });
    }
  }
  return out;
}

/** Build recent normalized user prompts & /btw side-questions for downstream consumers (e.g. Card Walk). */
export async function buildRecentQuestions(plugin, { days = 1, since = 0, limit = 200, includeBtw = true, homeDir = "" } = {}) {
  if (!plugin) return [];
  const ctx = resolveKernelContext(plugin);
  const tracking = ctx.tracking;
  if (tracking?.isLocalTrackingEnabled?.() === false) return [];
  const usage = tracking?.usage;
  if (!usage?.meta) return [];

  const autoTitles = ctx.host?.settings?.menuBarAutoTitles || null;
  const cutoffHours = resolveEffectiveDayCutoff(ctx.host?.app, ctx.host?.settings, ctx.tracking?._standaloneDayCutoff);
  const now = Date.now();
  const sinceMs = since > 0 ? Number(since) : bizWindowStartMs(now, days, cutoffHours);
  const agentOn = (agent) => (typeof tracking.agentEnabled === "function" ? tracking.agentEnabled(agent) : true);
  let fileRounds = null;
  const roundsFor = (sid) => (fileRounds ||= buildFileRoundsMap(usage)).get(sid) || [];
  const items = [];
  const seenKeys = new Set();

  for (const m of usage.meta.values()) {
    if (!m?.sid || !agentOn(m.agent)) continue;
    if (usage.delegatedOwnerOf?.(m.sid, m.agent)) continue;
    const isSideQuestion = Boolean(usage.isSideQuestionSession?.(m.sid) || m.isSideQuestion);
    if (m.isSubagent && !isSideQuestion) continue;
    const rounds = Array.isArray(m.rounds) && m.rounds.length ? m.rounds : roundsFor(m.sid);
    if (!rounds.length) continue;

    const client = clientPrefixOf(m.agent);
    const project = resolveProjectLabel(usage, m);
    const parentSid = String(m.sideParentSid || m.parentSid || "");
    const parentTitle = parentSid ? resolveParentTitle(usage, parentSid, autoTitles) : "";
    let lastUser = null;

    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      if (!r?.ask) continue;
      const at = Number(r.at || m.lastAt || 0);
      const isBtw = Boolean(r.isBtw || isSideQuestion);
      const ask = scrubAndClip(r.ask, 1200);
      if (!ask) continue;
      const prevAsk = (lastUser && (i - lastUser.idx) <= 6 && (!at || !lastUser.at || (at - lastUser.at) <= 15 * 60000))
        ? scrubAndClip(lastUser.ask, 160, { singleLine: true })
        : "";
      lastUser = { ask, at, idx: i };
      if (at < sinceMs) continue;
      if (!includeBtw && isBtw) continue;
      const roundNo = Number(r.n) || (i + 1);
      const btwOrigin = String(r.btwOrigin || (isSideQuestion ? (m.agent === "antigravity" ? "fork-side" : "side-question") : ""));
      items.push({
        agent: m.agent,
        client,
        sid: m.sid,
        parentSid,
        parentTitle,
        round: roundNo,
        at,
        date: bizDateOf(at, cutoffHours),
        project,
        ask,
        said: scrubAndClip(r.said || "", 600),
        isBtw,
        isSideQuestion,
        btwOrigin,
        src: `${client}:${m.sid}#R${roundNo}`,
        ...(prevAsk ? { prevAsk } : {}),
      });
      seenKeys.add(`${m.agent}:${m.sid}:${normKey(ask)}`);
    }
  }

  if (includeBtw) {
    for (const fc of usage.files?.values?.() || []) {
      if (!Array.isArray(fc.sideBtw) || !fc.sideBtw.length || !agentOn(fc.agent)) continue;
      const fileSid = String(fc.sid || "");
      const fm = fileSid ? usage.meta.get(fileSid) : null;
      const client = clientPrefixOf(fc.agent);
      for (let i = 0; i < fc.sideBtw.length; i++) {
        const sb = fc.sideBtw[i];
        const at = Number(sb?.at || 0);
        if (!at || at < sinceMs) continue;
        const ask = scrubAndClip(sb.ask, 1200);
        if (!ask) continue;
        const effSid = String(sb.sid || fileSid);
        const parentSid = String(sb.parentSid || fc.parentSid || fm?.sideParentSid || fm?.parentSid || fileSid);
        const effMeta = (effSid ? usage.meta.get(effSid) : null) || fm;
        const parentMeta = parentSid ? usage.meta.get(parentSid) : null;
        const project = (effMeta ? resolveProjectLabel(usage, effMeta) : "")
          || (parentMeta ? resolveProjectLabel(usage, parentMeta) : "")
          || sessionProjectName(fc.cwd || "");
        const parentTitle = parentSid ? resolveParentTitle(usage, parentSid, autoTitles) : "";
        const norm = normKey(ask);
        const dedupeKey = `${fc.agent}:${effSid}:${norm}`;
        const parentDedupeKey = parentSid ? `${fc.agent}:${parentSid}:${norm}` : "";
        if (seenKeys.has(dedupeKey) || (parentDedupeKey && seenKeys.has(parentDedupeKey))) continue;
        seenKeys.add(dedupeKey);
        if (parentDedupeKey) seenKeys.add(parentDedupeKey);
        items.push({
          agent: fc.agent,
          client,
          sid: effSid,
          parentSid,
          parentTitle,
          round: i + 1,
          at,
          date: bizDateOf(at, cutoffHours),
          project,
          ask,
          said: scrubAndClip(sb.said || "", 600),
          isBtw: true,
          isSideQuestion: true,
          btwOrigin: String(sb.btwOrigin || "slash-btw"),
          src: effSid ? `${client}:${effSid}#B${i + 1}` : `${client}:side#B${i + 1}`,
        });
      }
    }

    if (agentOn("claude")) {
      for (const hItem of await readClaudeHistoryBtw(sinceMs, cutoffHours, homeDir)) {
        const dedupeKey = `claude:${hItem.sid}:${normKey(hItem.ask)}`;
        if (hItem.sid && seenKeys.has(dedupeKey)) continue;
        if (!hItem.sid && items.some((x) => x.agent === "claude" && normKey(x.ask) === normKey(hItem.ask) && Math.abs(x.at - hItem.at) <= 60000)) {
          continue;
        }
        seenKeys.add(dedupeKey);
        const parentSid = hItem.sid || "";
        const parentMeta = parentSid ? usage.meta.get(parentSid) : null;
        const project = hItem.project || (parentMeta ? resolveProjectLabel(usage, parentMeta) : "");
        const parentTitle = parentSid ? resolveParentTitle(usage, parentSid, autoTitles) : "";
        items.push({ ...hItem, parentSid, parentTitle, project });
      }
    }
  }

  const byTime = (a, b) => (b.at - a.at) || a.src.localeCompare(b.src);
  const cap = Math.max(1, Math.min(1000, Number(limit) || 200));
  const btwItems = items.filter((x) => x.isBtw).sort(byTime);
  const normItems = items.filter((x) => !x.isBtw).sort(byTime);
  return btwItems.length >= cap
    ? btwItems.slice(0, cap)
    : [...btwItems, ...normItems.slice(0, cap - btwItems.length)].sort(byTime);
}

/** Collect redacted, chronologically sorted /btw items attached to a parent session. */
export function buildSessionBtwList(plugin, session, { settledOnly = false, sinceMs = 0, now = Date.now() } = {}) {
  const targetSid = typeof session === "string"
    ? session.trim()
    : String(session?.sid || session?.sessionId || "").trim();
  const usage = plugin ? resolveKernelContext(plugin).tracking?.usage : null;
  if (!targetSid || !usage) return [];
  const out = [];
  const seen = new Set();
  const add = (item) => {
    const at = Number(item.at || 0);
    if (sinceMs > 0 && at > 0 && at <= sinceMs) return;
    const ask = scrubAndClip(item.ask, 1200);
    const key = normKey(ask);
    if (!ask || seen.has(key)) return;
    seen.add(key);
    out.push({
      sid: String(item.sid || targetSid),
      at,
      ask,
      said: scrubAndClip(item.said || "", 1200),
      btwOrigin: String(item.btwOrigin || "slash-btw"),
      src: String(item.src || ""),
    });
  };
  for (const m of usage.meta?.values?.() || []) {
    if (!m?.sid) continue;
    const isSelf = m.sid === targetSid;
    const isChild = (m.sideParentSid === targetSid || m.parentSid === targetSid)
      && Boolean(usage.isSideQuestionSession?.(m.sid) || m.isSideQuestion);
    if (!isSelf && !isChild) continue;
    const client = clientPrefixOf(m.agent);
    const rounds = Array.isArray(m.rounds) ? m.rounds : [];
    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      if (!r?.ask || (!isChild && !r.isBtw)) continue;
      const at = Number(r.at || m.lastAt || 0);
      if (settledOnly) {
        const hasSaid = Boolean(r.said || r.summary || r.aborted || r.quota);
        if (!isChild && !hasSaid) continue;
        if (isChild && !hasSaid && m.state !== "wait" && m.state !== "quiet" && !(at > 0 && now - at > 20_000)) continue;
      }
      add({
        sid: m.sid,
        at,
        ask: r.ask,
        said: r.summary || r.said || "",
        btwOrigin: r.btwOrigin || (m.agent === "antigravity" ? "fork-side" : "side-question"),
        src: `${client}:${m.sid}#R${Number(r.n) || (i + 1)}`,
      });
    }
  }
  for (const fc of usage.files?.values?.() || []) {
    if (!Array.isArray(fc.sideBtw) || !fc.sideBtw.length) continue;
    const fileSid = String(fc.sid || "");
    const client = clientPrefixOf(fc.agent);
    for (let i = 0; i < fc.sideBtw.length; i++) {
      const sb = fc.sideBtw[i];
      const matches = sb.parentSid === targetSid
        || fc.parentSid === targetSid
        || sb.sid === targetSid
        || (fileSid === targetSid && !sb.sid);
      if (!matches) continue;
      const at = Number(sb.at || 0);
      if (settledOnly && !sb.said && !(at > 0 && now - at > 30_000)) continue;
      const effSid = String(sb.sid || fileSid || targetSid);
      add({
        sid: effSid,
        at,
        ask: sb.ask,
        said: sb.said || "",
        btwOrigin: sb.btwOrigin || "slash-btw",
        src: `${client}:${effSid}#B${i + 1}`,
      });
    }
  }
  return out.sort((a, b) => (a.at - b.at) || a.src.localeCompare(b.src));
}

export function formatBtwFeedMarkdown(items = []) {
  const rows = (items || []).map((x) => ({
    agent: x.agent || "",
    client: x.client || clientPrefixOf(x.agent),
    sid: x.sid || "",
    parentSid: x.parentSid || "",
    parentTitle: x.parentTitle || "",
    round: Number(x.round) || 1,
    at: Number(x.at) || 0,
    date: x.date || "",
    project: x.project || "",
    ask: scrubAndClip(x.ask || "", 1200),
    said: scrubAndClip(x.said || "", 600),
    btwOrigin: x.btwOrigin || "slash-btw",
    src: x.src || "",
  })).filter((x) => x.ask);
  return [
    "---",
    "private: true",
    "agent-deck-btw-feed: 1",
    "---",
    "",
    "<!-- Auto-generated by Agent Deck for cross-device /btw recall. Do not edit manually. -->",
    "",
    "```json",
    JSON.stringify(rows, null, 2),
    "```",
    "",
  ].join("\n");
}

async function ensureFolderRecursive(vault, dirPath) {
  const clean = String(dirPath || "").replace(/^\/+|\/+$/g, "");
  if (!clean) return;
  let cur = "";
  for (const part of clean.split("/")) {
    cur = cur ? `${cur}/${part}` : part;
    if (!vault.getAbstractFileByPath(cur)) await vault.createFolder(cur);
  }
}

/** Persist recent redacted /btw items to `<dream.dir>/_btw-feed.md` for mobile sync. */
export async function syncBtwFeedToVault(plugin, { days = 14, limit = 100, force = false, homeDir = "" } = {}) {
  if (!plugin) return false;
  const ctx = resolveKernelContext(plugin);
  const tracking = ctx.tracking;
  if (tracking?.isLocalTrackingEnabled?.() === false) return false;
  const vault = ctx.host?.app?.vault;
  if (!vault) return false;
  if (plugin._btwFeedSyncing) return false;
  const now = Date.now();
  if (!force && plugin._lastBtwFeedSyncAt && now - plugin._lastBtwFeedSyncAt < BTW_FEED_THROTTLE_MS) return false;
  plugin._btwFeedSyncing = true;
  try {
    plugin._lastBtwFeedSyncAt = now;
    const all = await buildRecentQuestions(plugin, { days, limit: Math.max(limit, 200), includeBtw: true, ...(homeDir ? { homeDir } : {}) });
    const btwRows = all.filter((x) => x.isBtw && x.ask).slice(0, Math.max(1, limit));
    const memDir = String(ctx.host?.settings?.dream?.dir || MEMORY_DIR_DEFAULT).replace(/^\/+|\/+$/g, "") || MEMORY_DIR_DEFAULT;
    const feedPath = `${memDir}/${MEMORY_BTW_FEED_FILE}`;
    const existing = vault.getAbstractFileByPath(feedPath);
    if (!btwRows.length && !existing) return false;
    const body = formatBtwFeedMarkdown(btwRows);
    if (body === plugin._lastBtwFeedBody && existing) return false;
    if (existing) {
      const cur = await vault.cachedRead(existing);
      if (cur === body) { plugin._lastBtwFeedBody = body; return false; }
      await vault.process(existing, () => body);
    } else {
      await ensureFolderRecursive(vault, memDir);
      await vault.create(feedPath, body);
    }
    plugin._lastBtwFeedBody = body;
    return true;
  } finally {
    plugin._btwFeedSyncing = false;
  }
}
