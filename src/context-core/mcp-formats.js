// Pure Node MCP config format codecs (TOML, DSH Cordis YAML, OpenCode JSON, standard JSON) & safe atomic writes.
// Zero Obsidian / Electron / i18n dependencies.

import fs from "node:fs";
import path from "node:path";
import { writeAtomicSync } from "../infra/platform.js";

export const MCP_SERVER_NAME = "agent-deck-memory";
export const DSH_RECALL_HOOK_ID = "agent-deck-memory-hook";

function normalizeCfgDir(dir) {
  return String(dir || "").trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

export function customConfigDirFlag(configDir) {
  return normalizeCfgDir(configDir);
}

export function buildMcpArgs(mcpScript, vaultPath, allowWrite = false, configDir = "", { scope = "" } = {}) {
  const args = [path.resolve(mcpScript), "--vault", path.resolve(vaultPath)];
  const customCfg = customConfigDirFlag(configDir);
  if (customCfg) args.push("--config-dir", customCfg);
  if (allowWrite) args.push("--allow-write");
  if (String(scope || "").trim().toLowerCase() === "shared") args.push("--scope", "shared");
  return args;
}

export function parseServerArgs(args = []) {
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  const script = list[0] || "";
  let vault = "";
  let configDir = "";
  let allowWrite = false;
  let scope = "";
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === "--vault" && list[i + 1]) { vault = list[++i]; continue; }
    if (a.startsWith("--vault=")) { vault = a.slice(8); continue; }
    if (a === "--config-dir" && list[i + 1]) { configDir = normalizeCfgDir(list[++i]); continue; }
    if (a.startsWith("--config-dir=")) { configDir = normalizeCfgDir(a.slice(13)); continue; }
    if (a === "--scope" && list[i + 1]) { scope = String(list[++i] || "").trim().toLowerCase(); continue; }
    if (a.startsWith("--scope=")) { scope = String(a.slice(8) || "").trim().toLowerCase(); continue; }
    if (a === "--allow-write") allowWrite = true;
  }
  return { script, vault, configDir, allowWrite, scope };
}

export function writeAtomicWithBackup(filePath, content, { backup = true } = {}) {
  let mode = 0o600;
  if (fs.existsSync(filePath)) {
    try {
      const st = fs.statSync(filePath);
      if (st.mode & 0o777) mode = st.mode & 0o777;
    } catch { /* fallback to restrictive 0o600 */ }
    if (backup) {
      const bakPath = `${filePath}.agent-deck.bak`;
      fs.copyFileSync(filePath, bakPath);
      if (process.platform !== "win32") {
        try { fs.chmodSync(bakPath, mode); } catch { /* ignore */ }
      }
    }
  }
  writeAtomicSync(filePath, content, { mode });
}

function parseTomlStringList(rawArrayText) {
  const out = [];
  const strRe = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  for (const m of String(rawArrayText || "").matchAll(strRe)) {
    if (m[1] !== undefined) {
      try { out.push(JSON.parse(`"${m[1]}"`)); } catch { out.push(m[1]); }
    } else if (m[2] !== undefined) {
      out.push(m[2]);
    }
  }
  return out;
}

function parseTomlSingleString(rawVal) {
  const s = String(rawVal || "").trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
  return s;
}

function parseTomlKeySegments(headerContent) {
  const s = String(headerContent || "").trim();
  const segs = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let key = "";
      while (i < s.length) {
        if (quote === '"' && s[i] === "\\" && i + 1 < s.length) {
          const esc = s[i + 1];
          key += esc === "n" ? "\n" : esc === "t" ? "\t" : esc;
          i += 2;
          continue;
        }
        if (s[i] === quote) { i++; break; }
        key += s[i++];
      }
      segs.push(key);
    } else {
      let key = "";
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) key += s[i++];
      if (!key) return null;
      segs.push(key);
    }
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i < s.length) {
      if (s[i] !== ".") return null;
      i++;
    }
  }
  return segs;
}

function matchTomlServerHeader(line, serverName) {
  const trimmed = String(line || "").trim();
  const hm = /^\[([^[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
  if (!hm) return { matched: false, isMain: false };
  const segs = parseTomlKeySegments(hm[1]);
  if (!segs || segs.length < 2 || segs[0] !== "mcp_servers" || segs[1] !== serverName) {
    return { matched: false, isMain: false };
  }
  return { matched: true, isMain: segs.length === 2 };
}

function findTomlSectionRanges(lines, serverName) {
  const anyHeaderRe = /^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*)?$/;
  const ranges = [];
  let i = 0;
  while (i < lines.length) {
    const info = matchTomlServerHeader(lines[i], serverName);
    if (info.matched) {
      const start = i;
      let end = i + 1;
      while (end < lines.length && !anyHeaderRe.test(lines[end])) end++;
      ranges.push({ start, end, isMain: info.isMain });
      i = end;
    } else {
      i++;
    }
  }
  return ranges;
}

function extractBracketArray(text) {
  const s = String(text || "");
  if (!s.startsWith("[")) return "";
  let inQuote = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuote) {
      if (inQuote === '"' && ch === "\\" && i + 1 < s.length) { i++; continue; }
      if (inQuote === "'" && ch === "'" && s[i + 1] === "'") { i++; continue; }
      if (ch === inQuote) inQuote = "";
      continue;
    }
    if (ch === '"' || ch === "'") inQuote = ch;
    else if (ch === "]") return s.slice(0, i + 1);
  }
  return "";
}

export function readTomlServer(text, serverName = MCP_SERVER_NAME) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const ranges = findTomlSectionRanges(lines, serverName);
  const main = ranges.find((r) => r.isMain);
  if (!main) return { found: false, command: "", args: [] };

  const block = lines.slice(main.start + 1, main.end).join("\n");
  const cmdMatch = /^\s*command\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/m.exec(block);
  const argsPrefix = /^\s*args\s*=\s*/m.exec(block);
  const argsSlice = argsPrefix ? block.slice(argsPrefix.index + argsPrefix[0].length) : "";
  const argsBracket = extractBracketArray(argsSlice);
  return {
    found: true,
    command: cmdMatch ? parseTomlSingleString(cmdMatch[1]) : "",
    args: argsBracket ? parseTomlStringList(argsBracket.slice(1, -1)) : [],
  };
}

export function upsertTomlServer(text, serverName = MCP_SERVER_NAME, { command = "node", args = [] } = {}) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  const headerName = /^[A-Za-z0-9_-]+$/.test(serverName) ? serverName : JSON.stringify(serverName);
  const blockLines = [
    `[mcp_servers.${headerName}]`,
    `command = ${JSON.stringify(command)}`,
    `args = [${args.map((a) => JSON.stringify(String(a))).join(", ")}]`,
  ];

  if (!normalized.trim()) return `${blockLines.join("\n")}\n`;

  const lines = normalized.split("\n");
  const ranges = findTomlSectionRanges(lines, serverName);
  const main = ranges.find((r) => r.isMain);

  if (!ranges.length) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push("", ...blockLines, "");
    return lines.join("\n");
  }

  const out = [];
  let inserted = false;
  for (let i = 0; i < lines.length; i++) {
    const hit = ranges.find((r) => i >= r.start && i < r.end);
    if (!hit) {
      out.push(lines[i]);
      continue;
    }
    if (!inserted && i === hit.start && (hit.isMain || !main)) {
      out.push(...blockLines);
      if (hit.end < lines.length && lines[hit.end - 1] === "") out.push("");
      inserted = true;
    }
  }
  while (out.length > 1 && out[out.length - 1] === "" && out[out.length - 2] === "") out.pop();
  const joined = out.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}\n`;
}

export function removeTomlServer(text, serverName = MCP_SERVER_NAME) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return normalized;
  const lines = normalized.split("\n");
  const ranges = findTomlSectionRanges(lines, serverName);
  if (!ranges.length) return normalized;

  const out = [];
  let removedJustBefore = false;
  for (let i = 0; i < lines.length; i++) {
    if (ranges.some((r) => i >= r.start && i < r.end)) {
      removedJustBefore = true;
      continue;
    }
    if (removedJustBefore) {
      if (lines[i] === "" && (!out.length || out[out.length - 1] === "")) continue;
      removedJustBefore = false;
    }
    out.push(lines[i]);
  }
  while (out.length && out[out.length - 1] === "" && out[out.length - 2] === "") out.pop();
  const cleaned = out.join("\n");
  if (!cleaned.trim()) return "";
  return cleaned.endsWith("\n") ? cleaned : `${cleaned}\n`;
}

function parseYamlScalar(rawVal) {
  const s = String(rawVal || "").trim();
  if (!s) return "";
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s.replace(/\s+#.*$/, "").trim();
}

function findClosingYamlQuoteIdx(str, quote) {
  const s = String(str || "");
  if (s.length < 2 || s[0] !== quote) return -1;
  let i = 1;
  while (i < s.length) {
    if (quote === '"' && s[i] === "\\" && i + 1 < s.length) {
      i += 2;
      continue;
    }
    if (quote === "'" && s[i] === "'" && s[i + 1] === "'") {
      i += 2;
      continue;
    }
    if (s[i] === quote) {
      const tail = s.slice(i + 1);
      return (!tail.trim() || /^\s+#/.test(tail)) ? i : -1;
    }
    i++;
  }
  return -1;
}

function collectYamlMultilineScalar(lines, startIdx, firstRaw) {
  const initial = String(firstRaw || "").trim();
  const quote = (initial.startsWith('"') || initial.startsWith("'")) ? initial[0] : "";
  if (!quote) return { value: parseYamlScalar(initial), nextIdx: startIdx };

  let closeIdx = findClosingYamlQuoteIdx(initial, quote);
  if (closeIdx >= 0) {
    return { value: parseYamlScalar(initial.slice(0, closeIdx + 1)), nextIdx: startIdx };
  }

  let acc = initial;
  let j = startIdx + 1;
  while (j < lines.length) {
    const nextRaw = String(lines[j] || "");
    const nextTrimStart = nextRaw.replace(/^[ \t]+/, "");
    if (quote === '"') {
      const trailMatch = acc.match(/\\+$/);
      const trailBs = trailMatch ? trailMatch[0].length : 0;
      if (trailBs % 2 === 1) {
        acc = acc.slice(0, -1) + nextTrimStart;
      } else if (!nextTrimStart.trim()) {
        acc = acc.replace(/[ \t]+$/, "") + "\\n";
      } else {
        acc = acc.replace(/[ \t]+$/, "") + " " + nextTrimStart;
      }
    } else if (!nextTrimStart.trim()) {
      acc = acc.replace(/[ \t]+$/, "") + "\n";
    } else {
      acc = acc.replace(/[ \t]+$/, "") + " " + nextTrimStart;
    }
    closeIdx = findClosingYamlQuoteIdx(acc, quote);
    if (closeIdx >= 0) {
      return { value: parseYamlScalar(acc.slice(0, closeIdx + 1)), nextIdx: j };
    }
    j++;
  }
  return { value: parseYamlScalar(acc), nextIdx: Math.max(startIdx, lines.length - 1) };
}

function parseYamlInlineArray(rawArr) {
  const inner = String(rawArr || "").trim().slice(1, -1).trim();
  if (!inner) return [];
  const out = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;
    const ch = inner[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      let val = "";
      i++;
      while (i < inner.length) {
        if (q === '"' && inner[i] === "\\" && i + 1 < inner.length) {
          val += inner[i] + inner[i + 1];
          i += 2;
          continue;
        }
        if (q === "'" && inner[i] === "'" && inner[i + 1] === "'") {
          val += "''";
          i += 2;
          continue;
        }
        if (inner[i] === q) { i++; break; }
        val += inner[i++];
      }
      out.push(parseYamlScalar(`${q}${val}${q}`));
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== ",") i++;
      const token = parseYamlScalar(inner.slice(start, i));
      if (token !== "") out.push(token);
    }
  }
  return out;
}

function validateDshCordisYamlText(text) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let firstCodeIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    firstCodeIdx = i;
    break;
  }
  if (firstCodeIdx < 0) return { normalized, lines, isEmptyArray: false, error: "" };
  const firstLine = lines[firstCodeIdx];
  const firstTrim = firstLine.trim();
  if (/^\[\]\s*(?:#.*)?$/.test(firstTrim)) {
    for (let j = firstCodeIdx + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t && !t.startsWith("#")) {
        return { normalized, lines, isEmptyArray: false, error: "YAML 顶层格式无效：期望列表结构" };
      }
    }
    return { normalized, lines, isEmptyArray: true, emptyIdx: firstCodeIdx, error: "" };
  }
  if (!/^-(\s|$)/.test(firstLine)) {
    return { normalized, lines, isEmptyArray: false, error: "YAML 顶层必须为 Cordis 列表项（以 - 开头或 []）" };
  }
  return { normalized, lines, isEmptyArray: false, error: "" };
}

function findDshEntryRanges(lines, entryId, { requireMcpName = true } = {}) {
  const ranges = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*-\s+)id\s*:\s*(.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    const idVal = parseYamlScalar(m[2]);
    if (idVal !== entryId) continue;
    const dashIndent = m[1].indexOf("-");
    let end = i + 1;
    while (end < lines.length) {
      const cur = lines[end];
      const trimmed = cur.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        end++;
        continue;
      }
      const indent = cur.search(/\S/);
      if (indent < dashIndent) break;
      if (indent === dashIndent && trimmed.startsWith("-")) break;
      end++;
    }
    while (end > i + 1 && lines[end - 1].trim() === "") end--;
    let inInsertBlock = false;
    let outerStart = -1;
    let outerEnd = -1;
    if (dashIndent > 0) {
      let up = i - 1;
      while (up >= 0 && (!lines[up].trim() || lines[up].trim().startsWith("#"))) up--;
      for (let probe = up; probe >= 0; probe--) {
        const cur = lines[probe];
        const trimmed = cur.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const indent = cur.search(/\S/);
        if (indent < dashIndent) {
          inInsertBlock = indent === 0 && /^-\s+insert\s*:\s*(?:#.*)?$/.test(trimmed);
          up = probe;
          break;
        }
      }
      if (inInsertBlock) {
        let blockEnd = end;
        while (blockEnd < lines.length) {
          const cur = lines[blockEnd];
          const trimmed = cur.trim();
          if (!trimmed || trimmed.startsWith("#")) { blockEnd++; continue; }
          if (cur.search(/\S/) === 0 && trimmed.startsWith("-")) break;
          blockEnd++;
        }
        let hasSibling = false;
        for (let k = up + 1; k < blockEnd; k++) {
          if (k >= i && k < end) continue;
          const kt = lines[k].trim();
          if (kt && !kt.startsWith("#")) { hasSibling = true; break; }
        }
        if (!hasSibling) {
          outerStart = up;
          outerEnd = end;
        }
      }
    }
    const blockText = lines.slice(i, end).join("\n");
    const hasDshMcpName = /^\s*name\s*:\s*["']?@deepseek-ai\/dsh-mcp-client["']?(?:\s+#.*)?$/m.test(blockText);
    if (!inInsertBlock && (!requireMcpName || !hasDshMcpName)) continue;
    ranges.push({ start: i, end, dashIndent, outerStart, outerEnd });
  }
  return ranges;
}

function dshServerId(serverName = MCP_SERVER_NAME) {
  return `mcp-${serverName}`;
}

function buildDshCordisChildItem(serverName, { command = "node", args = [] } = {}, dashIndent = 4) {
  const pad = " ".repeat(Math.max(0, dashIndent));
  const sub = " ".repeat(Math.max(0, dashIndent + 2));
  const cfgSub = " ".repeat(Math.max(0, dashIndent + 4));
  const formattedArgs = args.map((a) => JSON.stringify(String(a))).join(", ");
  return [
    `${pad}- id: ${dshServerId(serverName)}`,
    `${sub}name: "@deepseek-ai/dsh-mcp-client"`,
    `${sub}config:`,
    `${cfgSub}serverName: ${JSON.stringify(String(serverName))}`,
    `${cfgSub}transport: "stdio"`,
    `${cfgSub}command: ${JSON.stringify(String(command))}`,
    `${cfgSub}args: [${formattedArgs}]`,
  ];
}

function upsertDshEntryById(text, entryId, buildChildLines, { requireMcpName = true } = {}) {
  const check = validateDshCordisYamlText(text);
  if (check.error) throw new Error(check.error);
  const { lines, isEmptyArray, emptyIdx } = check;
  const fullBlock = ["- insert:", ...buildChildLines(4)];
  if (isEmptyArray) {
    const next = [...lines];
    next.splice(emptyIdx, 1, ...fullBlock);
    const joined = next.join("\n");
    return joined.endsWith("\n") ? joined : `${joined}\n`;
  }
  const ranges = findDshEntryRanges(lines, entryId, { requireMcpName });
  if (!ranges.length) {
    const next = [...lines];
    while (next.length && next[next.length - 1] === "") next.pop();
    if (next.length) next.push("");
    next.push(...fullBlock, "");
    return next.join("\n");
  }
  const out = [];
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    const hitIdx = ranges.findIndex((r) => {
      if (!replaced) return i >= r.start && i < r.end;
      const s = r.outerStart >= 0 ? r.outerStart : r.start;
      const e = r.outerEnd >= 0 ? r.outerEnd : r.end;
      return i >= s && i < e;
    });
    if (hitIdx < 0) {
      out.push(lines[i]);
      continue;
    }
    const hit = ranges[hitIdx];
    if (!replaced && i === hit.start) {
      out.push(...buildChildLines(hit.dashIndent));
      replaced = true;
    }
  }
  const joined = out.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}\n`;
}

function removeDshEntryById(text, entryId, { requireMcpName = true } = {}) {
  const check = validateDshCordisYamlText(text);
  if (check.error) throw new Error(check.error);
  if (check.isEmptyArray) return check.normalized;
  const { lines } = check;
  const ranges = findDshEntryRanges(lines, entryId, { requireMcpName });
  if (!ranges.length) return check.normalized;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const hit = ranges.find((r) => {
      const s = r.outerStart >= 0 ? r.outerStart : r.start;
      const e = r.outerEnd >= 0 ? r.outerEnd : r.end;
      return i >= s && i < e;
    });
    if (hit) continue;
    out.push(lines[i]);
  }
  while (out.length > 1 && out[out.length - 1] === "" && out[out.length - 2] === "") out.pop();
  const hasCode = out.some((l) => l.trim() && !l.trim().startsWith("#"));
  if (!hasCode) {
    while (out.length && out[out.length - 1] === "") out.pop();
    out.push("[]");
  }
  const joined = out.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}\n`;
}

export function readDshCordisServer(text, serverName = MCP_SERVER_NAME) {
  const check = validateDshCordisYamlText(text);
  if (check.error) return { found: false, command: "", args: [], error: check.error };
  const ranges = findDshEntryRanges(check.lines, dshServerId(serverName));
  if (!ranges.length) return { found: false, command: "", args: [], error: "" };
  const blockLines = check.lines.slice(ranges[0].start, ranges[0].end);
  let command = "";
  let args = [];
  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i];
    const cmdM = /^\s*command\s*:\s*(.+?)\s*$/.exec(line);
    if (cmdM) {
      const res = collectYamlMultilineScalar(blockLines, i, cmdM[1]);
      command = res.value;
      i = res.nextIdx;
      continue;
    }
    const argsM = /^(\s*)args\s*:\s*(.*?)\s*$/.exec(line);
    if (argsM) {
      const rawTail = argsM[2].trim();
      const inlineArr = rawTail.startsWith("[") ? extractBracketArray(rawTail) : "";
      if (inlineArr) {
        args = parseYamlInlineArray(inlineArr);
      } else if (!rawTail || rawTail.startsWith("#")) {
        const baseIndent = argsM[1].length;
        const collected = [];
        let lastJ = i;
        for (let j = i + 1; j < blockLines.length; j++) {
          const itemLine = blockLines[j];
          const trimmed = itemLine.trim();
          if (!trimmed || trimmed.startsWith("#")) {
            lastJ = j;
            continue;
          }
          const indent = itemLine.search(/\S/);
          if (indent <= baseIndent) break;
          const li = /^\s*-\s+(.*)$/.exec(itemLine);
          if (li) {
            const res = collectYamlMultilineScalar(blockLines, j, li[1]);
            collected.push(res.value);
            j = res.nextIdx;
            lastJ = j;
          } else {
            break;
          }
        }
        i = lastJ;
        args = collected;
      }
    }
  }
  return { found: true, command, args, error: "" };
}

export function upsertDshCordisServer(text, serverName = MCP_SERVER_NAME, { command = "node", args = [] } = {}) {
  return upsertDshEntryById(
    text,
    dshServerId(serverName),
    (indent) => buildDshCordisChildItem(serverName, { command, args }, indent),
    { requireMcpName: true },
  );
}

export function removeDshCordisServer(text, serverName = MCP_SERVER_NAME) {
  return removeDshEntryById(text, dshServerId(serverName), { requireMcpName: true });
}

function buildDshHookChildLines({ queryScript = "", vaultPath = "", configDir = "" } = {}, dashIndent = 4) {
  const pad = " ".repeat(Math.max(0, dashIndent));
  const sub = " ".repeat(Math.max(0, dashIndent + 2));
  const cfgSub = " ".repeat(Math.max(0, dashIndent + 4));
  const customCfg = customConfigDirFlag(configDir);
  const lines = [
    `${pad}- id: ${DSH_RECALL_HOOK_ID}`,
    `${sub}name: ${JSON.stringify(path.resolve(queryScript))}`,
    `${sub}config:`,
    `${cfgSub}vaultPath: ${JSON.stringify(path.resolve(vaultPath))}`,
  ];
  if (customCfg) lines.push(`${cfgSub}configDir: ${JSON.stringify(customCfg)}`);
  return lines;
}

export function readDshCordisHook(text) {
  const check = validateDshCordisYamlText(text);
  if (check.error) return { found: false, name: "", vaultPath: "", configDir: "", error: check.error };
  const ranges = findDshEntryRanges(check.lines, DSH_RECALL_HOOK_ID, { requireMcpName: false });
  if (!ranges.length) return { found: false, name: "", vaultPath: "", configDir: "", error: "" };
  const blockLines = check.lines.slice(ranges[0].start, ranges[0].end);
  let name = "", vaultPath = "", configDir = "";
  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i];
    const nm = /^\s*name\s*:\s*(.+?)\s*$/.exec(line);
    if (nm) {
      const res = collectYamlMultilineScalar(blockLines, i, nm[1]);
      name = res.value;
      i = res.nextIdx;
      continue;
    }
    const vm = /^\s*vaultPath\s*:\s*(.+?)\s*$/.exec(line);
    if (vm) {
      const res = collectYamlMultilineScalar(blockLines, i, vm[1]);
      vaultPath = res.value;
      i = res.nextIdx;
      continue;
    }
    const cm = /^\s*configDir\s*:\s*(.+?)\s*$/.exec(line);
    if (cm) {
      const res = collectYamlMultilineScalar(blockLines, i, cm[1]);
      configDir = res.value;
      i = res.nextIdx;
    }
  }
  return { found: true, name, vaultPath, configDir, error: "" };
}

export function upsertDshCordisHook(text, opts = {}) {
  return upsertDshEntryById(text, DSH_RECALL_HOOK_ID, (indent) => buildDshHookChildLines(opts, indent), { requireMcpName: false });
}

export function removeDshCordisHook(text) {
  return removeDshEntryById(text, DSH_RECALL_HOOK_ID, { requireMcpName: false });
}

const CLAUDE_CODE_HOOK_MARKER = "agent-deck-memory-hook";
const CLAUDE_CODE_CLIENT_ID = "claude-code";

function resolveHookPath(target, platform = process.platform) {
  const s = String(target || "");
  if (!s) return "";
  return platform === "win32" ? path.win32.resolve(s) : path.posix.resolve(s);
}

function shellQuoteHookArg(arg, platform = process.platform) {
  const s = String(arg || "");
  if (!s) return '""';
  if (platform === "win32") {
    if (/^[A-Za-z0-9_./:\\@=-]+$/.test(s)) return s;
    return `"${s.replace(/"/g, '\\"')}"`;
  }
  if (/^[A-Za-z0-9_./:@=-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function buildClaudeHookCommand({ nodeCmd = "node", queryScript = "", vaultPath = "", configDir = "", verb = "session-start", platform = process.platform } = {}) {
  const parts = [
    shellQuoteHookArg(nodeCmd || "node", platform),
    shellQuoteHookArg(resolveHookPath(queryScript, platform), platform),
    "hook",
    verb,
    "--vault",
    shellQuoteHookArg(resolveHookPath(vaultPath, platform), platform),
    "--client",
    CLAUDE_CODE_CLIENT_ID,
  ];
  const customCfg = customConfigDirFlag(configDir);
  if (customCfg) parts.push("--config-dir", shellQuoteHookArg(customCfg, platform));
  return parts.join(" ");
}

function isAgentDeckClaudeHookCommand(cmd) {
  return typeof cmd === "string" && (
    cmd.includes(CLAUDE_CODE_HOOK_MARKER) || /memory-query\.mjs["']?\s+hook\s+(?:session-start|prompt-recall)\b/.test(cmd)
  );
}

function findAgentDeckClaudeHookCommand(groups = []) {
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const hooks = Array.isArray(group.hooks) ? group.hooks : [];
    for (const h of hooks) {
      if (isAgentDeckClaudeHookCommand(h?.command)) return h.command;
    }
  }
  return "";
}

function stripAgentDeckClaudeHooks(groups = []) {
  const out = [];
  let changed = false;
  for (const group of groups) {
    if (!group || typeof group !== "object" || !Array.isArray(group.hooks)) {
      out.push(group);
      continue;
    }
    const kept = group.hooks.filter((h) => !isAgentDeckClaudeHookCommand(h?.command));
    if (kept.length !== group.hooks.length) {
      changed = true;
      if (kept.length) out.push({ ...group, hooks: kept });
    } else {
      out.push(group);
    }
  }
  return { list: out, changed };
}

function parseClaudeHookCommand(cmd = "", platform = process.platform) {
  const str = String(cmd || "");
  const tokens = [];
  let i = 0;
  while (i < str.length) {
    while (i < str.length && /\s/.test(str[i])) i++;
    if (i >= str.length || str[i] === "#") break;
    let tok = "";
    while (i < str.length && !/\s/.test(str[i])) {
      const ch = str[i];
      if (ch === "'") {
        i++;
        while (i < str.length && str[i] !== "'") tok += str[i++];
        if (i < str.length && str[i] === "'") i++;
      } else if (ch === '"') {
        i++;
        while (i < str.length && str[i] !== '"') {
          if (str[i] === "\\" && i + 1 < str.length && (str[i + 1] === '"' || (platform !== "win32" && str[i + 1] === "\\"))) {
            tok += str[i + 1];
            i += 2;
            continue;
          }
          tok += str[i++];
        }
        if (i < str.length && str[i] === '"') i++;
      } else if (platform !== "win32" && ch === "\\" && i + 1 < str.length) {
        tok += str[i + 1];
        i += 2;
      } else {
        tok += ch;
        i++;
      }
    }
    if (tok) tokens.push(tok);
  }
  const hookIdx = tokens.indexOf("hook");
  const nodeCmd = hookIdx > 1 ? tokens[0] : "";
  const script = hookIdx > 0 ? tokens[hookIdx - 1] : "";
  let vaultPath = "";
  let configDir = "";
  for (let j = Math.max(0, hookIdx); j < tokens.length; j++) {
    if (tokens[j] === "--vault" && tokens[j + 1]) vaultPath = tokens[++j];
    else if (tokens[j] === "--config-dir" && tokens[j + 1]) configDir = normalizeCfgDir(tokens[++j]);
  }
  return { nodeCmd, name: script, vaultPath, configDir };
}

function normHookComparePath(val, platform = process.platform) {
  const s = String(val || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? s.toLowerCase() : s;
}

export function readClaudeCodeHooks(text, { platform = process.platform } = {}) {
  const empty = { found: false, nodeCmd: "", name: "", vaultPath: "", configDir: "", outdated: false, error: "" };
  if (!String(text || "").trim()) return empty;
  try {
    const json = JSON.parse(text);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return { ...empty, error: "Claude Code settings.json 根节点不是对象" };
    }
    if (json.hooks !== undefined && (!json.hooks || typeof json.hooks !== "object" || Array.isArray(json.hooks))) {
      return { ...empty, error: "Claude Code settings.json 中 hooks 字段不是对象" };
    }
    const ss = Array.isArray(json.hooks?.SessionStart) ? json.hooks.SessionStart : [];
    const up = Array.isArray(json.hooks?.UserPromptSubmit) ? json.hooks.UserPromptSubmit : [];
    const ssCmd = findAgentDeckClaudeHookCommand(ss);
    const upCmd = findAgentDeckClaudeHookCommand(up);
    if (!ssCmd && !upCmd) return empty;
    if (!ssCmd || !upCmd) return { ...empty, found: true, outdated: true };
    const ssParsed = parseClaudeHookCommand(ssCmd, platform);
    const upParsed = parseClaudeHookCommand(upCmd, platform);
    const aligned = normHookComparePath(ssParsed.name, platform) === normHookComparePath(upParsed.name, platform)
      && normHookComparePath(ssParsed.vaultPath, platform) === normHookComparePath(upParsed.vaultPath, platform)
      && normalizeCfgDir(ssParsed.configDir) === normalizeCfgDir(upParsed.configDir)
      && normHookComparePath(ssParsed.nodeCmd, platform) === normHookComparePath(upParsed.nodeCmd, platform);
    if (!aligned) return { ...empty, found: true, outdated: true };
    return { found: true, ...ssParsed, outdated: false, error: "" };
  } catch (e) {
    return { ...empty, error: `JSON 解析失败：${e?.message || e}` };
  }
}

export function upsertClaudeCodeHooks(text, { nodeCmd = "node", queryScript = "", vaultPath = "", configDir = "", configPath = "", platform = process.platform } = {}) {
  const data = parseJsonObjectStrict(text, configPath);
  if (data.hooks !== undefined && (!data.hooks || typeof data.hooks !== "object" || Array.isArray(data.hooks))) {
    throw new Error(`配置文件 hooks 字段不是 JSON 对象：${configPath}`);
  }
  const prevHooks = data.hooks && typeof data.hooks === "object" ? { ...data.hooks } : {};
  const replaceEvent = (eventName, verb) => {
    const prevList = Array.isArray(prevHooks[eventName])
      ? stripAgentDeckClaudeHooks(prevHooks[eventName]).list
      : [];
    prevList.push({
      hooks: [{
        type: "command",
        command: buildClaudeHookCommand({ nodeCmd, queryScript, vaultPath, configDir, verb, platform }),
      }],
    });
    prevHooks[eventName] = prevList;
  };
  replaceEvent("SessionStart", "session-start");
  replaceEvent("UserPromptSubmit", "prompt-recall");
  return JSON.stringify({ ...data, hooks: prevHooks }, null, 2) + "\n";
}

export function removeClaudeCodeHooks(text) {
  if (!String(text || "").trim()) return text;
  const data = JSON.parse(text);
  if (!data?.hooks || typeof data.hooks !== "object") return text;
  const nextHooks = { ...data.hooks };
  let changed = false;
  for (const eventName of ["SessionStart", "UserPromptSubmit"]) {
    if (!Array.isArray(nextHooks[eventName])) continue;
    const stripped = stripAgentDeckClaudeHooks(nextHooks[eventName]);
    if (stripped.changed) {
      changed = true;
      if (stripped.list.length) nextHooks[eventName] = stripped.list;
      else delete nextHooks[eventName];
    }
  }
  if (!changed) return text;
  const nextData = { ...data };
  if (Object.keys(nextHooks).length) nextData.hooks = nextHooks;
  else delete nextData.hooks;
  return JSON.stringify(nextData, null, 2) + "\n";
}

function parseJsonObjectStrict(raw, configPath = "") {
  if (!String(raw || "").trim()) return {};
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`配置文件不是有效 JSON 对象：${configPath}`);
  }
  return data;
}

function readJsonWith(raw, extract) {
  if (!String(raw || "").trim()) return { found: false, command: "", args: [], error: "" };
  try {
    const json = JSON.parse(raw);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return { found: false, command: "", args: [], error: "配置文件根节点不是 JSON 对象" };
    }
    return extract(json);
  } catch (e) {
    return { found: false, command: "", args: [], error: `JSON 解析失败：${e?.message || e}` };
  }
}

export const FORMAT_CODECS = {
  toml: {
    defaultRaw: "",
    read: (raw, serverName) => readTomlServer(raw, serverName),
    upsert: (raw, serverName, entry) => upsertTomlServer(raw, serverName, entry),
    remove: (raw, serverName) => removeTomlServer(raw, serverName),
  },
  "dsh-cordis-yaml": {
    defaultRaw: "[]\n",
    read: (raw, serverName) => readDshCordisServer(raw, serverName),
    upsert: (raw, serverName, entry) => upsertDshCordisServer(raw, serverName, entry),
    remove: (raw, serverName) => removeDshCordisServer(raw, serverName),
  },
  "opencode-json": {
    defaultRaw: "",
    read: (raw, serverName) => readJsonWith(raw, (json) => {
      if (json.mcp !== undefined && (typeof json.mcp !== "object" || json.mcp === null || Array.isArray(json.mcp))) {
        return { found: false, command: "", args: [], error: "opencode.json 中 mcp 字段不是对象" };
      }
      if (json.mcp?.servers !== undefined && (typeof json.mcp.servers !== "object" || json.mcp.servers === null || Array.isArray(json.mcp.servers))) {
        return { found: false, command: "", args: [], error: "opencode.json 中 mcp.servers 字段不是对象" };
      }
      const entry = json.mcp?.servers?.[serverName] || json.mcp?.[serverName];
      if (!entry || typeof entry !== "object") return { found: false, command: "", args: [], error: "" };
      const cmdArr = Array.isArray(entry.command) ? entry.command.map((x) => String(x)) : [];
      return {
        found: true,
        command: cmdArr.length ? cmdArr[0] : String(entry.command || ""),
        args: cmdArr.length > 1 ? cmdArr.slice(1) : (Array.isArray(entry.args) ? entry.args.map((x) => String(x)) : []),
        error: "",
      };
    }),
    upsert: (raw, serverName, { command, args, configPath = "" }) => {
      const data = parseJsonObjectStrict(raw, configPath);
      if (data.mcp !== undefined && (typeof data.mcp !== "object" || data.mcp === null || Array.isArray(data.mcp))) {
        throw new Error(`配置文件 mcp 字段不是 JSON 对象：${configPath}`);
      }
      const prevMcp = data.mcp ? { ...data.mcp } : {};
      if (prevMcp.servers !== undefined && (typeof prevMcp.servers !== "object" || prevMcp.servers === null || Array.isArray(prevMcp.servers))) {
        throw new Error(`配置文件 mcp.servers 字段不是 JSON 对象：${configPath}`);
      }
      delete prevMcp[serverName];
      const nextServers = prevMcp.servers ? { ...prevMcp.servers } : {};
      nextServers[serverName] = { type: "local", command: [command, ...args] };
      return JSON.stringify({ ...data, mcp: { ...prevMcp, servers: nextServers } }, null, 2) + "\n";
    },
    remove: (raw, serverName) => {
      if (!String(raw || "").trim()) return raw;
      const data = JSON.parse(raw);
      const hasNested = Boolean(data?.mcp?.servers && Object.hasOwn(data.mcp.servers, serverName));
      const hasLegacy = Boolean(data?.mcp && Object.hasOwn(data.mcp, serverName));
      if (!hasNested && !hasLegacy) return raw;
      const nextMcp = { ...data.mcp };
      if (hasLegacy) delete nextMcp[serverName];
      if (hasNested) {
        const nextServers = { ...data.mcp.servers };
        delete nextServers[serverName];
        nextMcp.servers = nextServers;
      }
      return JSON.stringify({ ...data, mcp: nextMcp }, null, 2) + "\n";
    },
  },
  json: {
    defaultRaw: "",
    read: (raw, serverName) => readJsonWith(raw, (json) => {
      const entry = json.mcpServers?.[serverName];
      if (!entry || typeof entry !== "object") return { found: false, command: "", args: [], error: "" };
      return {
        found: true,
        command: String(entry.command || ""),
        args: Array.isArray(entry.args) ? entry.args.map((x) => String(x)) : [],
        error: "",
      };
    }),
    upsert: (raw, serverName, { command, args, configPath = "" }) => {
      const data = parseJsonObjectStrict(raw, configPath);
      const nextServers = (data.mcpServers && typeof data.mcpServers === "object" && !Array.isArray(data.mcpServers))
        ? { ...data.mcpServers }
        : {};
      nextServers[serverName] = { command, args };
      return JSON.stringify({ ...data, mcpServers: nextServers }, null, 2) + "\n";
    },
    remove: (raw, serverName) => {
      if (!String(raw || "").trim()) return raw;
      const data = JSON.parse(raw);
      if (!data?.mcpServers || !Object.hasOwn(data.mcpServers, serverName)) return raw;
      const nextServers = { ...data.mcpServers };
      delete nextServers[serverName];
      return JSON.stringify({ ...data, mcpServers: nextServers }, null, 2) + "\n";
    },
  },
};
