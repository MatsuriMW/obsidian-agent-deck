// Pure Node SQLite FTS5 trigram full-text index engine (`node:sqlite` Built-in).
// Zero native dependencies; gracefully degrades to `json-fallback` on older Node runtimes.
// Strict privacy boundary: `private: true` notes never enter `docs_fts`.

import fs from "node:fs";
import path from "node:path";
import { fencedLines, frontmatterEnd } from "../core/outline.js";
import { isPrivateFrontmatter } from "../core/memory-query-core.js";
import { loadNodeSqlite } from "../infra/sqlite.js";
import { aiGeneratedLineIndices, cleanUserNoteLine } from "./note-hygiene.js";

export { loadNodeSqlite };
export const FTS_SCHEMA_VERSION = 5;
const MAX_BODY_CHARS = 48000;

function extractCjkBigrams(text) {
  const counts = new Map();
  for (const run of String(text || "").match(/[\u4e00-\u9fff]{2,}/g) || []) {
    const chars = [...run];
    for (let i = 1; i < chars.length; i++) {
      const bg = chars[i - 1] + chars[i];
      counts.set(bg, (counts.get(bg) || 0) + 1);
    }
  }
  return counts;
}

export function ftsFilePath(cacheFile) {
  const s = String(cacheFile || "");
  if (!s) return "";
  return s.endsWith(".json") ? `${s.slice(0, -5)}.fts.sqlite` : `${s}.fts.sqlite`;
}

/** @param {string} raw @param {{ excludeAiLogs?: boolean, dataDir?: string }} [opts] */
function sanitizeBodyForFts(raw, { excludeAiLogs = true, dataDir } = {}) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const fenced = fencedLines(lines);
  const aiLines = excludeAiLogs ? aiGeneratedLineIndices(lines, { startLine: fmEnd, dataDir }) : new Set();
  const kept = [];
  let total = 0;

  for (let i = fmEnd; i < lines.length; i++) {
    if (aiLines.has(i)) continue;
    const clean = cleanUserNoteLine(lines[i], { inFence: fenced.has(i) }).trimEnd();
    if (!clean && !kept.length) continue;
    kept.push(clean);
    total += clean.length + 1;
    if (total >= MAX_BODY_CHARS) break;
  }
  return kept.join("\n").slice(0, MAX_BODY_CHARS).trim();
}

function createTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS docs (
      path TEXT PRIMARY KEY,
      mtime_ms REAL NOT NULL,
      size INTEGER NOT NULL,
      is_private INTEGER NOT NULL,
      is_generated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS doc_meta (
      path TEXT PRIMARY KEY,
      meta_json TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
      path UNINDEXED,
      title,
      meta,
      body,
      tokenize='trigram'
    );
    CREATE TABLE IF NOT EXISTS cjk_bigrams (
      term TEXT NOT NULL,
      path TEXT NOT NULL,
      title_tf INTEGER NOT NULL DEFAULT 0,
      meta_tf INTEGER NOT NULL DEFAULT 0,
      body_tf INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (term, path)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_cjk_bigrams_path ON cjk_bigrams(path);
  `);
}

function ensureSchema(db, { realVault, excludedKey, excludeAiLogs = true, forceRebuild = false }) {
  createTables(db);
  const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
  const curVer = getMeta.get("schema_version")?.v || "";
  const curExcl = getMeta.get("excluded_key")?.v || "";
  const curExcludeAi = getMeta.get("exclude_ai_logs")?.v || "";
  const wantExcludeAi = String(Boolean(excludeAiLogs));
  const reset = forceRebuild || curVer !== String(FTS_SCHEMA_VERSION) || curExcl !== excludedKey || curExcludeAi !== wantExcludeAi;
  if (reset) {
    db.exec("DROP TABLE IF EXISTS doc_meta; DROP TABLE IF EXISTS cjk_bigrams; DROP TABLE IF EXISTS docs_fts; DROP TABLE IF EXISTS docs;");
    createTables(db);
    const setMeta = db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
    setMeta.run("schema_version", String(FTS_SCHEMA_VERSION));
    setMeta.run("excluded_key", excludedKey);
    setMeta.run("exclude_ai_logs", wantExcludeAi);
    setMeta.run("vault", realVault);
    setMeta.run("sync_complete", "0");
  }
  return { reset };
}

export function loadFtsDocMeta(ftsFile, { excludedKey = "", excludeAiLogs = true } = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile || !fs.existsSync(ftsFile)) return { ok: false, entries: {}, updatedAt: 0 };
  let db = null;
  try {
    db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3000 });
    db.exec("PRAGMA busy_timeout = 3000;");
    const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
    if ((getMeta.get("schema_version")?.v || "") !== String(FTS_SCHEMA_VERSION)) return { ok: false, entries: {}, updatedAt: 0 };
    if ((getMeta.get("excluded_key")?.v || "") !== excludedKey) return { ok: false, entries: {}, updatedAt: 0 };
    if ((getMeta.get("exclude_ai_logs")?.v || "") !== String(Boolean(excludeAiLogs))) return { ok: false, entries: {}, updatedAt: 0 };
    if ((getMeta.get("sync_complete")?.v || "") !== "1") return { ok: false, entries: {}, updatedAt: 0 };
    const rows = db.prepare("SELECT path, meta_json FROM doc_meta").all();
    const entries = {};
    for (const row of rows) {
      try {
        entries[row.path] = JSON.parse(row.meta_json);
      } catch {
        return { ok: false, entries: {}, updatedAt: 0 };
      }
    }
    const updatedAt = Number(getMeta.get("updated_at")?.v) || 0;
    return { ok: true, entries, updatedAt };
  } catch {
    return { ok: false, entries: {}, updatedAt: 0 };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export function peekFtsIndexStatus(ftsFile) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile || !fs.existsSync(ftsFile)) return null;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3000 });
    db.exec("PRAGMA busy_timeout = 3000;");
    const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
    if ((getMeta.get("schema_version")?.v || "") !== String(FTS_SCHEMA_VERSION)) return null;
    if ((getMeta.get("sync_complete")?.v || "") !== "1") return null;
    const agg = db.prepare(
      "SELECT COUNT(*) AS total, COALESCE(SUM(is_private), 0) AS priv, COALESCE(SUM(is_generated), 0) AS gen FROM docs",
    ).get();
    const totalFiles = Number(agg?.total) || 0;
    const privateCount = Number(agg?.priv) || 0;
    const generatedCount = Number(agg?.gen) || 0;
    const indexedFiles = Math.max(0, totalFiles - privateCount - generatedCount);
    const excludeRaw = getMeta.get("exclude_ai_logs")?.v;
    const updatedAt = Number(getMeta.get("updated_at")?.v) || fs.statSync(ftsFile).mtimeMs || 0;
    return {
      exists: true,
      ftsEngine: "sqlite-fts5",
      indexedFiles,
      generatedCount,
      privateCount,
      totalFiles,
      updatedAt,
      excludeAiLogs: excludeRaw === undefined ? true : excludeRaw !== "false",
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

export function ftsNeedsSync(ftsFile, { excludedKey = "", excludeAiLogs = true, entries = {} } = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile) return false;
  if (!fs.existsSync(ftsFile)) return true;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3000 });
    db.exec("PRAGMA busy_timeout = 3000;");
    const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
    if ((getMeta.get("schema_version")?.v || "") !== String(FTS_SCHEMA_VERSION)) return true;
    if ((getMeta.get("excluded_key")?.v || "") !== excludedKey) return true;
    if ((getMeta.get("exclude_ai_logs")?.v || "") !== String(Boolean(excludeAiLogs))) return true;
    if ((getMeta.get("sync_complete")?.v || "") !== "1") return true;
    const rows = db.prepare("SELECT path, mtime_ms, size, is_private, is_generated FROM docs").all();
    const expectedKeys = Object.keys(entries);
    if (rows.length !== expectedKeys.length) return true;
    const metaCount = Number(db.prepare("SELECT COUNT(*) AS n FROM doc_meta").get()?.n) || 0;
    if (metaCount !== expectedKeys.length) return true;
    for (const row of rows) {
      const entry = Object.hasOwn(entries, row.path) ? entries[row.path] : null;
      if (!entry) return true;
      if (
        row.mtime_ms !== (entry.mtimeMs || 0) ||
        row.size !== (entry.size || 0) ||
        row.is_private !== (entry.private ? 1 : 0) ||
        row.is_generated !== (entry.isGenerated ? 1 : 0)
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

/**
 * @param {string} ftsFile
 * @param {{ realVault?: string, dataDir?: string, excludedKey?: string, entries?: Record<string, any>, changedRawMap?: any, deletedPaths?: string[], readRawByPath?: any, forceRebuild?: boolean, excludeAiLogs?: boolean }} [opts]
 */
export function syncFtsIndex(ftsFile, {
  realVault = "",
  dataDir,
  excludedKey = "",
  entries = {},
  changedRawMap = null,
  deletedPaths = [],
  readRawByPath = null,
  forceRebuild = false,
  excludeAiLogs = true,
} = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile) return { enabled: false, engine: "json-fallback", syncedCount: 0, dirty: false };

  fs.mkdirSync(path.dirname(ftsFile), { recursive: true });
  const db = new sqlite.DatabaseSync(ftsFile, { timeout: 5000 });
  let syncedCount = 0;
  let skippedUnreadable = 0;

  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;");
    db.exec("BEGIN IMMEDIATE");
    try {
      const { reset } = ensureSchema(db, { realVault, excludedKey, excludeAiLogs, forceRebuild });
      const existing = new Map();
      const existingMetaPaths = new Set();
      if (!reset) {
        for (const row of db.prepare("SELECT path, mtime_ms, size, is_private, is_generated FROM docs").all()) {
          existing.set(row.path, row);
        }
        for (const row of db.prepare("SELECT path FROM doc_meta").all()) {
          existingMetaPaths.add(row.path);
        }
      }

      const delDoc = db.prepare("DELETE FROM docs WHERE path = ?");
      const delDocMeta = db.prepare("DELETE FROM doc_meta WHERE path = ?");
      const delFts = db.prepare("DELETE FROM docs_fts WHERE path = ?");
      const delBigram = db.prepare("DELETE FROM cjk_bigrams WHERE path = ?");
      const upsertDoc = db.prepare(
        "INSERT OR REPLACE INTO docs (path, mtime_ms, size, is_private, is_generated) VALUES (?, ?, ?, ?, ?)",
      );
      const upsertDocMeta = db.prepare("INSERT OR REPLACE INTO doc_meta (path, meta_json) VALUES (?, ?)");
      const insFts = db.prepare("INSERT INTO docs_fts (path, title, meta, body) VALUES (?, ?, ?, ?)");
      const insBigram = db.prepare("INSERT INTO cjk_bigrams (term, path, title_tf, meta_tf, body_tf) VALUES (?, ?, ?, ?, ?)");
      const setMeta = db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
      setMeta.run("sync_complete", "0");

      for (const rel of deletedPaths) {
        delBigram.run(rel);
        delFts.run(rel);
        delDocMeta.run(rel);
        delDoc.run(rel);
      }
      for (const rel of existing.keys()) {
        if (!Object.hasOwn(entries, rel)) {
          delBigram.run(rel);
          delFts.run(rel);
          delDocMeta.run(rel);
          delDoc.run(rel);
        }
      }

      for (const [rel, entry] of Object.entries(entries)) {
        const isPriv = entry.private ? 1 : 0;
        const isGen = entry.isGenerated ? 1 : 0;
        const prev = existing.get(rel);
        const docChanged = !prev || prev.mtime_ms !== entry.mtimeMs || prev.size !== entry.size || prev.is_private !== isPriv || prev.is_generated !== isGen;
        if (docChanged || !existingMetaPaths.has(rel)) {
          upsertDocMeta.run(rel, JSON.stringify(entry));
        }
        if (!docChanged) {
          continue;
        }
        if (isPriv || isGen) {
          delBigram.run(rel);
          delFts.run(rel);
          upsertDoc.run(rel, entry.mtimeMs || 0, entry.size || 0, isPriv, isGen);
          syncedCount++;
          continue;
        }

        let raw = changedRawMap?.get(rel);
        if (raw == null && typeof readRawByPath === "function") {
          try { raw = readRawByPath(rel); } catch { raw = null; }
        }
        if (raw == null) {
          // Leave existing docs row stale/absent and mark DB incomplete so later incremental sync retries.
          skippedUnreadable++;
          continue;
        }
        delBigram.run(rel);
        delFts.run(rel);
        upsertDoc.run(rel, entry.mtimeMs || 0, entry.size || 0, isPriv, isGen);
        if (isPrivateFrontmatter(raw)) {
          upsertDoc.run(rel, entry.mtimeMs || 0, entry.size || 0, 1, isGen);
          upsertDocMeta.run(rel, JSON.stringify({ ...entry, private: true }));
          syncedCount++;
          continue;
        }

        const titleText = [entry.name || "", ...(entry.aliases || [])].filter(Boolean).join(" ");
        const metaText = [
          entry.def || "",
          entry.domain || "",
          entry.category || "",
          entry.type || "",
          ...(entry.tags || []),
          ...((entry.headings || []).map((h) => h.title)),
        ].filter(Boolean).join(" ");
        const bodyText = sanitizeBodyForFts(raw, { excludeAiLogs, dataDir });
        insFts.run(rel, titleText, metaText, bodyText);
        const tBg = extractCjkBigrams(titleText);
        const mBg = extractCjkBigrams(metaText);
        const bBg = extractCjkBigrams(bodyText);
        const allBg = new Set([...tBg.keys(), ...mBg.keys(), ...bBg.keys()]);
        for (const bg of allBg) {
          insBigram.run(bg, rel, tBg.get(bg) || 0, mBg.get(bg) || 0, bBg.get(bg) || 0);
        }
        syncedCount++;
      }
      setMeta.run("exclude_ai_logs", String(Boolean(excludeAiLogs)));
      setMeta.run("updated_at", String(Date.now()));
      setMeta.run("sync_complete", skippedUnreadable === 0 ? "1" : "0");
      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }

    return { enabled: true, engine: "sqlite-fts5", syncedCount, dirty: skippedUnreadable > 0 };
  } finally {
    db.close();
  }
}

function parseQueryTerms(query) {
  const clean = String(query || "").trim();
  const phrases = [];
  const rest = clean.replace(/"([^"]+)"/g, (_, p) => {
    const t = p.trim();
    if (t) phrases.push(t);
    return " ";
  });
  const tokens = rest.split(/[\s,，、;；]+/).map((s) => s.trim()).filter(Boolean);
  const all = [];
  const seen = new Set();
  for (const item of [...phrases, ...tokens]) {
    const low = item.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      all.push({ text: item, low, quoted: phrases.includes(item) });
    }
  }
  return { phrases, all };
}

function quoteFtsTerm(term) {
  return `"${String(term || "").replace(/"/g, '""')}"`;
}

function buildWindowSnippet(text, needleLow, maxLen = 96) {
  const src = String(text || "").replace(/\s+/g, " ").trim();
  if (!src) return "";
  const idx = src.toLowerCase().indexOf(needleLow);
  if (idx < 0) return src.slice(0, maxLen);
  const start = Math.max(0, idx - 24);
  const end = Math.min(src.length, idx + needleLow.length + 60);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < src.length ? "…" : "";
  const rawMatch = src.slice(idx, idx + needleLow.length);
  return `${prefix}${src.slice(start, idx)}«${rawMatch}»${src.slice(idx + needleLow.length, end)}${suffix}`;
}

export function searchFtsIndex(ftsFile, query, { limit = 24, filterPath = null } = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile || !fs.existsSync(ftsFile)) return [];
  const { phrases, all } = parseQueryTerms(query);
  if (!all.length) return [];

  const wantLimit = Math.max(1, Math.min(100, Number(limit) || 24));
  const ftsTerms = all.filter((t) => t.text.length >= 3);
  const shortTerms = all.filter((t) => t.text.length > 0 && t.text.length < 3);
  const pathAllowed = typeof filterPath === "function" ? filterPath : null;

  let db = null;
  try {
    try {
      db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3000 });
      db.exec("PRAGMA busy_timeout = 3000;");
    } catch {
      try { db?.close(); } catch { /* ignore */ }
      db = new sqlite.DatabaseSync(ftsFile, { timeout: 3000 });
      db.exec("PRAGMA busy_timeout = 3000; PRAGMA query_only = ON;");
    }
    if (ftsTerms.length) {
      const sql = `
        SELECT path,
               snippet(docs_fts, 3, '«', '»', '…', 14) AS snip,
               title,
               meta,
               body,
               bm25(docs_fts, 0.0, 4.0, 2.0, 1.0) AS rank
        FROM docs_fts
        WHERE docs_fts MATCH ?
        ORDER BY rank
        LIMIT ? OFFSET ?
      `;
      const queryFiltered = (expr) => {
        const stmt = db.prepare(sql);
        const batchSize = pathAllowed || shortTerms.length ? Math.max(wantLimit * 4, 80) : wantLimit;
        const hits = [];
        for (let offset = 0; offset < 2000; offset += batchSize) {
          const batch = stmt.all(expr, batchSize, offset);
          for (const r of batch) {
            if (pathAllowed && !pathAllowed(r.path)) continue;
            if (shortTerms.length) {
              const hay = `${r.title || ""}\n${r.meta || ""}\n${r.body || ""}`.toLowerCase();
              if (!shortTerms.every((t) => hay.includes(t.low))) continue;
            }
            hits.push(r);
            if (hits.length >= wantLimit) break;
          }
          if (hits.length >= wantLimit || batch.length < batchSize) break;
        }
        return hits;
      };

      const andExpr = ftsTerms.map((t) => quoteFtsTerm(t.text)).join(" ");
      let rows = queryFiltered(andExpr);
      if (!rows.length && ftsTerms.length > 1) {
        const orExpr = ftsTerms.map((t) => quoteFtsTerm(t.text)).join(" OR ");
        rows = queryFiltered(orExpr);
      }
      return rows.slice(0, wantLimit).map((r, ftsRank) => {
        const snip = String(r.snip || "").trim() || buildWindowSnippet(r.body || r.title || "", ftsTerms[0].low);
        const hay = `${r.title || ""}\n${r.body || ""}`.toLowerCase();
        const isPhrase = phrases.some((p) => hay.includes(p.toLowerCase())) || (all.length === 1 && all[0].text.length >= 4 && hay.includes(all[0].low));
        return {
          path: r.path,
          snippet: snip.slice(0, 140),
          matchKind: isPhrase ? "phrase" : "fts5",
          ftsRank,
          bm25: Number(r.rank) || 0,
        };
      });
    }

    // Sub-3-character CJK/Latin fallback (e.g. "记忆", "A股", "UI") with field-weighted ranking.
    const cjkTerm = shortTerms.find((t) => /^[\u4e00-\u9fff]{2}$/.test(t.low));
    const primary = cjkTerm || shortTerms[0];
    const subStmt = cjkTerm
      ? db.prepare(`
          SELECT d.path, d.title, d.meta, d.body,
                 (c.title_tf * 4.0 + c.meta_tf * 2.0 + CASE WHEN c.body_tf > 12 THEN 12 ELSE c.body_tf END) AS cjk_score
          FROM cjk_bigrams c
          JOIN docs_fts d ON d.path = c.path
          WHERE c.term = ?
          ORDER BY cjk_score DESC, d.path ASC
          LIMIT ? OFFSET ?
        `)
      : db.prepare(`
          SELECT path, title, meta, body,
                 ((instr(lower(title), ?) > 0) * 4.0 + (instr(lower(meta), ?) > 0) * 2.0 + (instr(lower(body), ?) > 0)) AS cjk_score
          FROM docs_fts
          WHERE instr(lower(body), ?) > 0 OR instr(lower(title), ?) > 0 OR instr(lower(meta), ?) > 0
          ORDER BY cjk_score DESC, path ASC
          LIMIT ? OFFSET ?
        `);
    const batchSize = pathAllowed ? Math.max(wantLimit * 4, 120) : wantLimit * 3;
    const matched = [];
    for (let offset = 0; offset < 4000; offset += batchSize) {
      const subRows = cjkTerm
        ? subStmt.all(cjkTerm.low, batchSize, offset)
        : subStmt.all(primary.low, primary.low, primary.low, primary.low, primary.low, primary.low, batchSize, offset);
      for (const r of subRows) {
        if (pathAllowed && !pathAllowed(r.path)) continue;
        const hay = `${r.title || ""}\n${r.meta || ""}\n${r.body || ""}`.toLowerCase();
        if (!shortTerms.every((t) => hay.includes(t.low))) continue;
        matched.push({
          path: r.path,
          snippet: buildWindowSnippet(r.body || r.meta || r.title || "", primary.low),
          matchKind: "substr",
          ftsRank: matched.length,
        });
        if (matched.length >= wantLimit) break;
      }
      if (matched.length >= wantLimit || subRows.length < batchSize) break;
    }
    return matched;
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}
