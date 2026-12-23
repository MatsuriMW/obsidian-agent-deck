// Pure external memory document unpacker (Claude memories.json / ZIP / dropped files)
// and 0-Token Markdown-to-memories splitter. Zero Obsidian / DOM / i18n dependencies.
import { inflateRawSync } from "zlib";
import { sliceFrontmatter } from "./core/outline.js";
import {
  KIND_BY_LABEL,
  MEMORY_KINDS,
  MEMORY_STATES,
  inferMemoryKind,
  memoryIdOf,
  parseMemoryFile,
} from "./memory-store.js";

function oneLine(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

// 兼容直接扔进 Claude 导出的 memories-*.json（展开里面的 memory_files）或普通 Markdown 文档。
export function expandImportedDocs(docs = []) {
  const out = [];
  for (const doc of docs || []) {
    if (!doc || typeof doc.content !== "string") continue;
    const name = String(doc.name || doc.path || "未命名.md");
    if (name.toLowerCase().endsWith(".json")) {
      try {
        const data = JSON.parse(doc.content);
        if (Array.isArray(data?.memory_files)) {
          for (const mf of data.memory_files) {
            if (mf && typeof mf.content === "string" && mf.content.trim()) {
              const date = /^\d{4}-\d{2}-\d{2}/.exec(String(mf.updated_at || ""))?.[0] || doc.date || "";
              out.push({ name: String(mf.path || name).replace(/^\/+/, ""), path: String(mf.path || name).replace(/^\/+/, ""), content: mf.content, date });
            }
          }
          continue;
        }
      } catch { /* 非 JSON 或结构不同则按普通文本回退 */ }
    }
    out.push({ name, path: String(doc.path || name), content: doc.content, date: doc.date || "" });
  }
  return out;
}

// 解析标准 ZIP（如 Claude 导出的 memories-000.zip）内的 .md / .json / .txt 文本，无需外部命令或第三方库。
export function unzipTextEntries(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const out = [];
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const flags = buf.readUInt16LE(offset + 6);
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const dataStart = offset + 30 + nameLen + extraLen;
    if ((flags & 0x08) !== 0 || dataStart + compSize > buf.length) break;
    const rawName = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const name = rawName.replace(/\\/g, "/");
    const raw = buf.subarray(dataStart, dataStart + compSize);
    offset = dataStart + compSize;
    if (!name || name.endsWith("/") || !/\.(?:md|markdown|txt|json)$/i.test(name)) continue;
    try {
      const content = (method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null)?.toString("utf8");
      if (content && content.trim()) out.push({ name, path: name, content });
    } catch { /* 跳过损坏条目 */ }
  }
  return out;
}

export async function readDroppedBrowserFiles(fileList) {
  const docs = [];
  for (const file of Array.from(fileList || [])) {
    if (!file) continue;
    const name = String(file.name || "未命名.md");
    const date = file.lastModified ? new Date(file.lastModified).toISOString().slice(0, 10) : "";
    if (/\.zip$/i.test(name) && typeof file.arrayBuffer === "function") {
      for (const entry of unzipTextEntries(await file.arrayBuffer())) {
        docs.push({ ...entry, date });
      }
      continue;
    }
    if (!/\.(?:md|markdown|txt|json)$/i.test(name) || typeof file.text !== "function") continue;
    const content = await file.text();
    if (content && content.trim()) docs.push({ name, path: name, content, date });
  }
  return expandImportedDocs(docs);
}

// 模式 A（0 Token 规则拆条）：支持单条记忆文件、旧版长列表、Claude [stated] 导出与普通 Markdown 列表。
export function parseMarkdownToMemories(docs = [], { defaultDate = "" } = {}) {
  const fallbackDay = /^\d{4}-\d{2}-\d{2}$/.test(defaultDate) ? defaultDate : new Date().toISOString().slice(0, 10);
  const expanded = expandImportedDocs(docs);
  const out = [], seen = new Set();
  const push = (item) => {
    const text = oneLine(item.text);
    if (!text || text.length < 4 || text.length > 500) return;
    const id = item.id || memoryIdOf(text);
    if (seen.has(id) || seen.has(memoryIdOf(text))) return;
    seen.add(id);
    seen.add(memoryIdOf(text));
    const kind = MEMORY_KINDS[item.kind] ? item.kind : inferMemoryKind(text, item.kind);
    const date = /^\d{4}-\d{2}-\d{2}/.exec(String(item.date || ""))?.[0] || fallbackDay;
    out.push({
      id,
      kind,
      type: MEMORY_KINDS[kind],
      text,
      state: MEMORY_STATES.includes(item.state) ? item.state : "有效",
      date,
      sources: Array.isArray(item.sources) && item.sources.length ? item.sources : item.source ? [item.source] : [],
    });
  };

  for (const doc of expanded) {
    const raw = String(doc.content || "");
    const single = parseMemoryFile(raw);
    if (single) {
      push({ ...single, date: single.date || doc.date });
      continue;
    }
    const { lines, fmLines, end } = sliceFrontmatter(raw);
    let bodyStart = 0, fmDate = doc.date || "";
    if (fmLines && end > 0) {
      bodyStart = end + 1;
      for (const l of fmLines) {
        const m = /^(?:date|updated_at|created_at|synced_at):\s*"?(\d{4}-\d{2}-\d{2})/.exec(l.trim());
        if (m) { fmDate = m[1]; break; }
      }
    }
    const label = String(doc.path || doc.name || "外部导入").replace(/\\/g, "/").replace(/\.md$/i, "");
    const srcRef = label.includes("/") && !label.startsWith("http") ? `[[${label}]]` : label;
    let inFence = false, extractedFromDoc = 0;

    for (let i = bodyStart; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(?:`{3,}|~{3,})/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      if (/^\s+-\s+(?:状态|来源)：/.test(line)) continue;
      const legacy = /^- \*\*(事实|偏好|待验证规律|项目经验)\*\*：(.+?)(?: \^dream-[a-f0-9]+)?$/.exec(line.trim());
      if (legacy) {
        let j = i + 1, state = "有效";
        const sources = [];
        while (j < lines.length && /^\s+\S/.test(lines[j])) {
          const st = /^\s+-\s+状态：(有效|已拒绝|已被替代)/.exec(lines[j]);
          const sr = /^\s+-\s+来源：(.*)$/.exec(lines[j]);
          if (st) state = st[1];
          if (sr && sr[1].trim()) sources.push(sr[1].trim());
          j++;
        }
        push({ kind: KIND_BY_LABEL[legacy[1]] || "fact", text: legacy[2], state, date: fmDate, sources: sources.length ? sources : [`${srcRef}（第 ${i + 1} 行）；原文：${oneLine(legacy[2])}`] });
        extractedFromDoc++;
        i = j - 1;
        continue;
      }
      const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
      if (!bullet) continue;
      let text = bullet[1].trim().replace(/\s+\^[A-Za-z0-9-]+$/, "").trim();
      if (!text || /^[-_*]{3,}$/.test(text) || /^⤴\s+\[\[/.test(text)) continue;
      let hint = "";
      const tagMatch = /^\[([A-Za-z_\u4e00-\u9fff-]+)\]\s*(.+)$/.exec(text);
      if (tagMatch) {
        hint = tagMatch[1];
        text = tagMatch[2].trim();
      }
      const boldKind = /^\*\*(事实|偏好|待验证规律|项目经验)\*\*[：:]\s*(.+)$/.exec(text);
      if (boldKind) {
        hint = boldKind[1];
        text = boldKind[2].trim();
      }
      if (text.length < 6) continue;
      push({
        kind: inferMemoryKind(text, hint),
        text,
        date: fmDate,
        source: `${srcRef}（第 ${i + 1} 行）；原文：${oneLine(text).slice(0, 240)}`,
      });
      extractedFromDoc++;
    }

    if (!extractedFromDoc) {
      const paragraphs = lines
        .slice(bodyStart)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && !l.startsWith("<!--") && !/^[-_*]{3,}$/.test(l));
      if (paragraphs.length === 1 && paragraphs[0].length >= 6 && paragraphs[0].length <= 400) {
        push({
          kind: inferMemoryKind(paragraphs[0]),
          text: paragraphs[0],
          date: fmDate,
          source: `${srcRef}；原文：${oneLine(paragraphs[0]).slice(0, 240)}`,
        });
      }
    }
  }
  return out;
}
