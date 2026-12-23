// Shared JSONL session discovery, parsing, and conversation helpers for vertical drivers.

import fs from "fs";
import path from "path";
import { splitLines, stripBom } from "../infra/platform.js";

const fsp = fs.promises;

function matchesAnyExtension(name, extensions) {
  const low = name.toLowerCase();
  return extensions.some((ext) => low.endsWith(ext));
}

function collectJsonlFilesSync(dir, depth, extensions, out) {
  if (!dir || depth < 0) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      collectJsonlFilesSync(abs, depth - 1, extensions, out);
    } else if (ent.isFile() && matchesAnyExtension(ent.name, extensions)) {
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      const sid = path.basename(ent.name).replace(/\.jsonl(?:\.zstd|\.zst)?$/i, "");
      out.push({ sid, path: abs, mtimeMs: st.mtimeMs || 0, size: st.size || 0 });
    }
  }
}

async function collectJsonlFilesAsyncRecursive(dir, depth, extensions, out) {
  if (!dir || depth < 0) return;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      await collectJsonlFilesAsyncRecursive(abs, depth - 1, extensions, out);
    } else if (ent.isFile() && matchesAnyExtension(ent.name, extensions)) {
      let st;
      try { st = await fsp.stat(abs); } catch { continue; }
      const sid = path.basename(ent.name).replace(/\.jsonl(?:\.zstd|\.zst)?$/i, "");
      out.push({ sid, path: abs, mtimeMs: st.mtimeMs || 0, size: st.size || 0 });
    }
  }
}

/** Discovers JSONL session files across candidate directories synchronously. */
export function discoverJsonlFiles(dirs, { depth = 5, extensions = [".jsonl"] } = {}) {
  const sessions = [];
  for (const dir of dirs) collectJsonlFilesSync(dir, depth, extensions, sessions);
  return { sessions };
}

/** Discovers JSONL session files across candidate directories asynchronously. */
export async function discoverJsonlFilesAsync(dirs, { depth = 5, extensions = [".jsonl"] } = {}) {
  const sessions = [];
  for (const dir of dirs) await collectJsonlFilesAsyncRecursive(dir, depth, extensions, sessions);
  return { sessions };
}

/** Builds a lightweight `parser.parseSession` wrapper around a streaming line ingestor. */
export function makeJsonlParser(agent, ingestFn) {
  return (rawText, meta = {}) => {
    const fc = {
      path: String(meta?.path || ""),
      agent,
      sid: String(meta?.sid || ""),
      days: new Map(),
      msgs: new Map(),
      titles: new Map(),
      rounds: { seen: new Set(), list: [] },
    };
    const metaMap = new Map();
    const titles = new Map();
    const ctx = {
      usage: {
        meta: metaMap,
        titles,
        noteMeta(_fc, sid, fields) {
          if (!sid) return;
          metaMap.set(sid, { ...(metaMap.get(sid) || {}), ...fields });
        },
        noteClientTitle(sid, title) {
          if (sid && title) titles.set(sid, title);
        },
        subNotice() {},
      },
      stepText: () => "",
      startRound() {},
      finishRound() {},
      dayKey: () => "",
    };
    for (const line of splitLines(stripBom(rawText))) {
      if (line.trim()) ingestFn(ctx, line, fc, new Set());
    }
    return {
      entries: [...metaMap.entries()].map(([sid, v]) => ({ sid, ...v })),
      usages: [...fc.msgs.values()],
    };
  };
}

const textOf = (content) => (typeof content === "string"
  ? content
  : (Array.isArray(content) ? content : [])
      .filter((b) => ["text", "input_text", "output_text"].includes(b?.type))
      .map((b) => b.text || "")
      .join("\n"));

/** Parses user/assistant conversation turns from DSH, Claude/Qoder/QwenWork, Codex, or WorkBuddy JSONL logs. */
export function parseStandardJsonlConversation(dialect, source, { sid = "" } = {}) {
  const effAgent = dialect === "claude-jsonl" ? "claude"
    : dialect === "workbuddy-jsonl" ? "workbuddy"
      : dialect === "codex-jsonl" ? "codex"
        : dialect;
  const messages = [];
  const seen = new Map();
  for (const line of splitLines(stripBom(source))) {
    if (!line) continue;
    if (effAgent === "dsh" && !line.includes("user/message") && !line.includes("assistant/message")) continue;
    if ((effAgent === "claude" || effAgent === "qoder" || effAgent === "qwenwork") && !line.includes('"user"') && !line.includes('"assistant"')) continue;
    if (effAgent === "codex" && !line.includes("response_item")) continue;
    if (effAgent === "workbuddy" && !line.includes('"message"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    let role;
    let text;
    let id;
    if (effAgent === "dsh" && ["user/message", "assistant/message"].includes(d.type)) {
      if (d.type === "user/message" && d.data?.source?.kind && d.data.source.kind !== "user") continue;
      role = d.type === "user/message" ? "user" : "assistant";
      text = textOf(d.data?.message?.content ?? d.data?.content);
      id = d.data?.message?.id || d.data?.id;
    } else if ((effAgent === "claude" || effAgent === "qoder" || effAgent === "qwenwork") && ["user", "assistant"].includes(d.type) && !d.isSidechain) {
      const lineSid = String(d.sessionId || d.session_id || "").trim();
      if (sid && lineSid && lineSid !== sid) continue;
      role = d.type;
      text = textOf(d.message?.content);
      id = d.uuid;
    } else if (effAgent === "codex" && d.type === "response_item" && d.payload?.type === "message") {
      role = d.payload.role;
      text = textOf(d.payload.content);
      id = d.payload.id;
    } else if (effAgent === "workbuddy" && d.type === "message") {
      role = d.role;
      text = textOf(d.content);
      id = d.id;
    }
    if (!["user", "assistant"].includes(role) || !text?.trim()) continue;
    const message = { role, text, at: d.time || Date.parse(d.timestamp) || 0 };
    const key = id && `${role}:${id}`;
    if (key && seen.has(key)) messages[seen.get(key)] = message;
    else {
      if (key) seen.set(key, messages.length);
      messages.push(message);
    }
  }
  return messages;
}
