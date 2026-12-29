// Agent Deck — streaming JSONL/Zstd file discovery, incremental reader, and stream path identity.

import fs from "fs";
import path from "path";
import { decompress } from "fzstd";
import { AGENTS } from "../constants.js";
import { pathKey, splitLines, stripBom } from "../infra/platform.js";
import { codexPrefixChanged, isCodexLog, resetCodexHeader } from "./agent-ingestors.js";
import { isSkippedCustomDir, resolveDirEntryAsync } from "../adapters/generic-jsonl-sessions.js";
import { getDriver } from "../drivers/index.js";

const fsp = fs.promises;

function isZstdMagicBytes(buf) {
  if (!buf || buf.length < 4) return false;
  const u32 = buf.readUInt32LE(0);
  return u32 === 0xfd2fb528 || (u32 >= 0x184d2a50 && u32 <= 0x184d2a5f);
}

export async function hasZstdMagic(filePath) {
  let fd = null;
  try {
    fd = await fsp.open(filePath, "r");
    const magic = Buffer.alloc(4);
    const { bytesRead } = await fd.read(magic, 0, 4, 0);
    return bytesRead === 4 && isZstdMagicBytes(magic);
  } catch {
    return false;
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
}

export function resolveStreamFileMeta(p, agent) {
  const base = path.basename(p).replace(/\.jsonl(?:\.zstd|\.zst)?$/i, "");
  const flat = p.replace(/\\/g, "/");
  const sm = !isCodexLog(agent) && /([0-9a-f]{8}-[0-9a-f-]{27})\/subagents\/agent-([^/]+)\.jsonl$/i.exec(flat);
  const agm = agent === "antigravity" ? /\/brain\/([^/]+)\/\.system_generated\/logs\/transcript\.jsonl$/i.exec(flat) : null;
  const sid = sm ? sm[1] : agm ? agm[1] : base.startsWith("session-") ? base : (/([0-9a-f]{8}-[0-9a-f-]{27})/.exec(base) || [])[1] || base;
  const app = base.startsWith("session-")
    ? "dsh"
    : agent === "antigravity"
      ? ((flat.includes("/.gemini/antigravity-cli/") || flat.includes("/antigravity/cli/brain/")) ? "cli" : "antigravity")
      : "";
  return {
    sid,
    app,
    zstd: /\.(?:zstd|zst)$/i.test(p),
    sub: sm ? sm[2] : "",
    parentSid: sm ? sm[1] : "",
  };
}

export async function walkStreamDir(usage, dir, depth, agent = "", visitedReal = null) {
  const out = [];
  const isJsonl = (name) => /\.jsonl(?:\.zstd|\.zst)?$/i.test(String(name || ""));
  const isCustom = Boolean(AGENTS[agent]?.customTracking);
  let seenDirs = visitedReal;
  if (isCustom && !seenDirs) {
    seenDirs = new Set();
    try { seenDirs.add(pathKey(await fsp.realpath(dir))); } catch { seenDirs.add(pathKey(dir)); }
  }
  let ents;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) {
    if (e?.code === "ENOTDIR" || e?.code === "ENOENT") {
      try {
        if (isJsonl(dir) && (await fsp.stat(dir)).isFile()) out.push(dir);
      } catch { /* missing */ }
    }
    return out;
  }
  const drvStream = getDriver(agent)?.stream;
  const skipDirs = drvStream?.skipDirs;
  const onlyFiles = drvStream?.onlyFiles;
  const ignoreFiles = drvStream?.ignoreFiles;
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (isCustom && (e.isDirectory() || e.isSymbolicLink())) {
      if (isSkippedCustomDir(e.name)) continue;
      if (depth > 0 && await resolveDirEntryAsync(p, e, seenDirs)) {
        out.push(...await usage.walk(p, depth - 1, agent, seenDirs));
      }
    } else if (e.isDirectory()) {
      if (skipDirs && skipDirs.includes(e.name)) continue;
      if (depth > 0) out.push(...await usage.walk(p, depth - 1, agent));
    } else if (e.isFile()) {
      const lower = e.name.toLowerCase();
      if (onlyFiles) {
        if (onlyFiles.includes(lower)) out.push(p);
      } else if (ignoreFiles && ignoreFiles.includes(lower)) {
        continue;
      } else if (isJsonl(lower)) {
        out.push(p);
      }
    }
  }
  return out;
}

export async function readJsonlStream(usage, p, agent, st, touched) {
  const fc = usage.ensureFile(p, agent);
  if (fc.sub && !fc.metaRead) {
    fc.metaRead = true;
    usage.readSubMeta(p, fc).catch(() => {});
  }
  const fh = await fsp.open(p, "r");
  try {
    const replaced = await codexPrefixChanged(fh, fc, st.size);
    if (usage.files.get(p) !== fc) return;
    const wasCompressed = Boolean(fc.zstd || fc.zOff > 0 || fc.zHead || fc.zCarry);
    const compactedChanged = Boolean(fc.compacted && (st.size !== fc.size || st.mtimeMs !== fc.mtime));
    if (st.size < fc.size || wasCompressed || compactedChanged || replaced) {
      if (fc.days instanceof Map) for (const k of fc.days.keys()) touched?.add?.(k);
      usage._subtractFileMsgMeta(fc);
      resetCodexHeader(usage, fc);
      fc.size = 0; fc.offset = 0; fc.zstd = false; fc.zOff = 0; fc.zHead = ""; fc.zCarry = ""; fc._streamSidSet = false; fc.compacted = false;
      fc.days = new Map(); fc.msgs = new Map(); fc.titles = new Map();
      fc.live = null; fc.lives = null; fc.tot = null; fc.tasks = null;
      fc.rounds = null; fc.roundsBySid = null; fc.roundsSid = ""; fc.hook = null;
      fc.firstStepIndex = null; fc.hasToolCalls = false; fc.isSideQuestion = false; fc.sideBtw = null;
      if (wasCompressed) usage.dirty = true;
    }
    fc.mtime = st.mtimeMs;
    if (st.size === fc.offset) { fc.size = st.size; return; }
    const readStart = fc.offset;
    const len = st.size - readStart;
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, buf.length, readStart);
    if (usage.files.get(p) !== fc) return;
    fc.size = st.size;
    const end = buf.lastIndexOf(10);
    const isGeneric = AGENTS[agent]?.customTrackingFormat === "generic-jsonl";
    let chunk = "";
    if (end >= 0) {
      fc.offset += end + 1;
      chunk = buf.toString("utf8", 0, end);
      if (readStart === 0) chunk = stripBom(chunk);
    }
    if (isGeneric) {
      const tailStart = end >= 0 ? end + 1 : 0;
      const tail = buf.subarray(tailStart);
      if (tail.length > 0 && tail.length <= 262144) {
        let tailText = tail.toString("utf8").trim();
        if (readStart === 0 && tailStart === 0) tailText = stripBom(tailText);
        if (tailText) {
          try {
            JSON.parse(tailText);
            chunk = chunk ? `${chunk}\n${tailText}` : tailText;
            fc.offset = st.size;
          } catch { /* partial line still being written; keep offset before tail */ }
        } else if (end < 0) {
          fc.offset = st.size;
        }
      }
    }
    if (!chunk) return;
    const lines = splitLines(chunk);
    usage.dirty = true;
    for (let i = 0; i < lines.length; i++) {
      if (usage.files.get(p) !== fc) return;
      usage.ingestJsonl(lines[i], fc, touched);
      if (i % 500 === 499) await new Promise((r) => setImmediate(r));
    }
  } finally { await fh.close(); }
}

export async function readDshStream(usage, p, st, touched) {
  if (/\.(?:zstd|zst)$/i.test(p) || await hasZstdMagic(p)) {
    usage.ensureFile(p, "dsh").zstd = true;
    return usage.readZstdJsonl(p, "dsh", st, touched);
  }
  return usage.readJsonl(p, "dsh", st, touched);
}

export async function readZstdJsonlStream(usage, p, agent, st, touched) {
  const fc = usage.ensureFile(p, agent);
  if (fc.mtime === st.mtimeMs && fc.size === st.size) return;
  const fd = await fsp.open(p, "r");
  try {
    const head = Buffer.alloc(Math.min(64, st.size));
    await fd.read(head, 0, head.length, 0);
    const headHex = head.toString("hex");
    const grown = !fc.compacted && fc.zOff > 0 && st.size >= fc.zOff && fc.zHead === headHex;
    const from = grown ? fc.zOff : 0;
    const raw = Buffer.alloc(st.size - from);
    await fd.read(raw, 0, raw.length, from);
    let bytes = null, used = raw.length;
    try { bytes = decompress(raw); }
    catch {
      for (let i = raw.length - 4; i > 0 && !bytes; i--) {
        if (raw[i] !== 0x28 || raw[i + 1] !== 0xb5 || raw[i + 2] !== 0x2f || raw[i + 3] !== 0xfd) continue;
        try { bytes = decompress(raw.subarray(0, i)); used = i; } catch { /* an earlier frame */ }
      }
      if (!bytes) return;
    }
    if (!grown) {
      if (fc.days instanceof Map) for (const k of fc.days.keys()) touched?.add?.(k);
      usage._subtractFileMsgMeta(fc);
      resetCodexHeader(usage, fc);
      fc.offset = 0; fc.zstd = true; fc._streamSidSet = false; fc.compacted = false;
      fc.days = new Map(); fc.msgs = new Map(); fc.titles = new Map(); fc.live = null; fc.lives = null; fc.tot = null; fc.tasks = null; fc.rounds = null; fc.roundsBySid = null; fc.roundsSid = ""; fc.hook = null; fc.zCarry = "";
      fc.firstStepIndex = null; fc.hasToolCalls = false; fc.isSideQuestion = false; fc.sideBtw = null;
    }
    if (usage.files.get(p) !== fc) return;
    fc.mtime = used === raw.length ? st.mtimeMs : 0;
    fc.size = from + used;
    fc.zOff = from + used;
    fc.zHead = headHex;
    let decoded = Buffer.from(bytes).toString("utf8");
    if (from === 0 && !fc.zCarry) decoded = stripBom(decoded);
    const text = (fc.zCarry || "") + decoded;
    const cut = text.lastIndexOf("\n");
    fc.zCarry = cut < 0 ? text : text.slice(cut + 1);
    const lines = cut < 0 ? [] : splitLines(text.slice(0, cut));
    if (AGENTS[agent]?.customTrackingFormat === "generic-jsonl" && used === raw.length && fc.zCarry.trim()) {
      try {
        JSON.parse(fc.zCarry.trim());
        lines.push(fc.zCarry.trim());
        fc.zCarry = "";
      } catch { /* partial trailing line */ }
    }
    usage.dirty = true;
    for (let i = 0; i < lines.length; i++) {
      if (usage.files.get(p) !== fc) return;
      usage.ingestJsonl(lines[i], fc, touched);
      if (i % 500 === 499) await new Promise((r) => setImmediate(r));
    }
  } finally { await fd.close(); }
}
