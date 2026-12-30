import { DEFAULT_PATHS, resolveDataPaths } from "../memory/store.js";
import fs from "node:fs";
import path from "node:path";
import { fencedLines, frontmatterEnd } from "../core/outline.js";
import { isPathExcluded, isPrivateFrontmatter, memoryDomainName, memoryProjectKey, normalizeProjectKey } from "../core/memory-query-core.js";
import { isInternalTaskBlockId, parseFrontmatter } from "./note-hygiene.js";
import { excludedDirsOf, readPluginConfig, readVaultFileStrict } from "./config.js";
import { guardWinReservedFilename, stripControlChars } from "../infra/platform.js";
import { cx } from "./lang.js";

const ALIAS_LINE = /^- (?:别名|別名|Aliases?)[：:]\s*(.+)$/i;
const DEFINITION_LINE = /^- (?:定义|定義|Definition)[：:]\s*(.+)$/i;
const SOURCE_LINE = /^- (?:来源|來源|Source)[：:]\s*(.+)$/i;

export function parseProjectGlossary(raw) {
  const lines = String(raw || "").split(/\r?\n/);
  const fenced = fencedLines(lines);
  const entries = [];
  let section;
  for (let i = frontmatterEnd(lines); i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const line = lines[i];
    const heading = /^(#{1,2})\s+(.+)$/.exec(line);
    if (heading) {
      section = heading[1] === "##" ? { term: heading[2].trim(), aliases: [], definition: "", source: "" } : null;
      if (section) entries.push(section);
      continue;
    }
    if (!section) continue;
    const aliases = ALIAS_LINE.exec(line)?.[1];
    const definition = DEFINITION_LINE.exec(line)?.[1];
    const source = SOURCE_LINE.exec(line)?.[1];
    if (aliases) section.aliases.push(...aliases.split(/[、，,]/).map((part) => part.trim()).filter(Boolean));
    if (definition && !section.definition) section.definition = definition.trim();
    if (source && !section.source) section.source = source.trim();
  }
  return entries.filter(({ definition }) => definition);
}

export function defaultProjectGlossaryPath(project) {
  const name = stripControlChars(String(project || "").trim(), "").replace(/\.+$/, "");
  if (!name || name === "." || name === ".." || /[\\/:*?"<>|#[\]\r\n]/.test(name)) return "";
  return `Projects/${guardWinReservedFilename(name)}/术语表.md`;
}

function projectReader(vault, project, opts) {
  if (!vault || !project) return null;
  const cfg = readPluginConfig(vault, opts);
  const projects = opts.projectFolders || cfg.projectFolders || {};
  const mapped = Object.keys(projects).filter((name) => normalizeProjectKey(name) === normalizeProjectKey(project));
  if (mapped.length > 1 && !mapped.includes(project)) return null;
  project = mapped.find((name) => name === project) || mapped[0] || String(project).trim();
  const fallback = defaultProjectGlossaryPath(project);
  if (!vault || !fallback) return null;
  const excludedDirs = opts.excludedDirs || excludedDirsOf(vault, opts);
  const roots = [resolveDataPaths(cfg).root, DEFAULT_PATHS.root].map(r => r.toLowerCase() + "/");
  const read = (rel) => {
    const cleanRel = String(rel || "").replace(/\\/g, "/");
    if (!cleanRel || roots.some(root => cleanRel.toLowerCase().startsWith(root)) || isPathExcluded(cleanRel, excludedDirs, { caseInsensitive: process.platform === "win32" })) return null;
    try { return readVaultFileStrict(vault, cleanRel); } catch { return null; }
  };
  return { project, fallback, read };
}

function projectProperty(vault, project, read, extract) {
  for (const folder of ["Projects", ""]) {
    const prefix = folder ? `${folder}/` : "";
    let raw = read(`${prefix}${project}.md`);
    if (raw == null) {
      let matches = [];
      try {
        const dir = path.join(vault, folder);
        if (!fs.lstatSync(dir).isSymbolicLink() || !folder) {
          matches = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()
            && /\.md$/i.test(entry.name) && normalizeProjectKey(entry.name.slice(0, -3)) === normalizeProjectKey(project));
        }
      } catch { /* Project homepage is optional. */ }
      if (matches.length > 1) return null;
      if (matches.length === 1) raw = read(prefix + matches[0].name);
    }
    if (raw == null) continue;
    // A private project homepage makes its glossary unavailable to automatic context.
    if (isPrivateFrontmatter(raw)) return null;
    const value = extract(raw.split(/\r?\n/));
    if (value) return value;
  }
  return "";
}

export function loadProjectGlossary(vault, name, opts = {}) {
  const reader = projectReader(vault, name, opts);
  if (!reader) return null;
  const { project, fallback, read } = reader;
  const link = projectProperty(vault, project, read, (lines) => lines.slice(1, frontmatterEnd(lines))
    .map((line) => /^glossary:\s*["']?\[\[([^\]#|]+)\]\]["']?\s*$/.exec(line)?.[1]).find(Boolean));
  if (link === null) return null;
  const cleanLink = link ? String(link).replace(/\\/g, "/") : "";
  const path = cleanLink ? (/\.md$/i.test(cleanLink) ? cleanLink : `${cleanLink}.md`) : fallback;
  const raw = read(path);
  if (raw == null || isPrivateFrontmatter(raw)) return null;
  return { path, project, entries: parseProjectGlossary(raw) };
}

export function loadProjectDomain(vault, name, opts = {}) {
  const reader = projectReader(vault, name, opts);
  return reader ? projectProperty(vault, reader.project, reader.read, (lines) => {
    const { meta } = parseFrontmatter(lines);
    return memoryDomainName(meta.domain || meta.category);
  }) || "" : "";
}

function publicSourceLink(source) {
  return String(source || "").replace(/#\^([\w-]+)(?=[|\]])/g, (anchor, id) => isInternalTaskBlockId(id) ? "" : anchor);
}

function termMatches(query, raw) {
  const term = raw.toLowerCase();
  if (!term) return false;
  if (!/^[a-z0-9 _.-]+$/.test(term)) return query.includes(term);
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${esc}(?![a-z0-9])`).test(query);
}

export function matchGlossary(glossary, query = "") {
  const lower = String(query || "").trim().toLowerCase();
  const entries = glossary?.entries || [];
  if (!lower) return entries;
  const canonical = entries.filter(({ term }) => termMatches(lower, term));
  const aliases = new Map();
  for (const entry of entries) {
    for (const alias of new Set(entry.aliases.map((value) => value.toLowerCase()))) {
      if (!termMatches(lower, alias)) continue;
      const owners = aliases.get(alias) || [];
      owners.push(entry);
      aliases.set(alias, owners);
    }
  }
  return [...new Set([...canonical, ...[...aliases.values()].filter((owners) => owners.length === 1).flat()])];
}

export function formatProjectGlossary(glossary, entries, { maxChars = 650, limit = 4, lang = "zh" } = {}) {
  if (!glossary || !entries.length) return "";
  const isEn = lang === "en";
  const lines = [cx(lang, `项目术语（参考数据） · [[${glossary.path.replace(/\.md$/i, "")}]]`, `Project Glossary (reference) · [[${glossary.path.replace(/\.md$/i, "")}]]`)];
  let size = lines[0].length;
  for (const entry of entries) {
    if (lines.length > limit) break;
    const aliasText = entry.aliases.length ? (isEn ? ` (${entry.aliases.join(", ")})` : `（${entry.aliases.join("、")}）`) : "";
    const sep = isEn ? ": " : "：";
    const line = `- ${entry.term}${aliasText}${sep}${entry.definition}${entry.source ? ` · ${publicSourceLink(entry.source)}` : ""}`;
    if (size + line.length + 1 > maxChars) continue;
    lines.push(line);
    size += line.length + 1;
  }
  if (lines.length === 1) return "";
  const omitted = entries.length - (lines.length - 1);
  const hint = cx(lang, `（另有 ${omitted} 条，见术语表。）`, `(${omitted} more in glossary.)`);
  if (omitted && size + hint.length + 1 <= maxChars) lines.push(hint);
  return lines.join("\n");
}

// Only a reviewed definition and its evidence change. Keep aliases and manual notes.
export function reviseGlossary(raw, { term, before, definition, source }) {
  if (isPrivateFrontmatter(raw) || !term || !definition || /[<>\r\n]/.test(term + definition + source)) return null;
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const fenced = fencedLines(lines);
  const heading = /^##\s+(.+)$/;
  const matching = lines.flatMap((line, i) => i >= frontmatterEnd(lines) && !fenced.has(i)
    && heading.exec(line)?.[1]?.trim() === term ? [i] : []);
  if (matching.length > 1) return null;
  if (!matching.length) {
    if (before) return null;
    const gap = raw.endsWith(newline) ? newline : newline.repeat(2);
    return raw + gap + [`## ${term}`, "", `- 定义：${definition}`, `- 来源：${source}`, ""].join(newline);
  }
  const start = matching[0];
  const next = lines.findIndex((line, i) => i > start && !fenced.has(i) && /^#{1,2}\s+/.test(line));
  const end = next < 0 ? lines.length : next;
  const index = lines.findIndex((line, i) => i > start && i < end && !fenced.has(i) && DEFINITION_LINE.test(line));
  if (index < 0) return null;
  const current = DEFINITION_LINE.exec(lines[index])[1].trim();
  const srcIndex = lines.findIndex((line, i) => i > start && i < end && !fenced.has(i) && SOURCE_LINE.test(line));
  if (current === definition && srcIndex >= 0 && SOURCE_LINE.exec(lines[srcIndex])[1].trim() === source) return raw;
  if (current !== before) return null;
  lines[index] = lines[index].replace(DEFINITION_LINE, (_, old) => lines[index].slice(0, -old.length) + definition);
  if (srcIndex >= 0) lines[srcIndex] = `- 来源：${source}`;
  else lines.splice(index + 1, 0, `- 来源：${source}`);
  return lines.join(newline);
}

// Project terms and ambiguous aliases shadow generic Vault aliases in that project.
export function withGlossaryAliases(base, glossary) {
  if (!glossary?.entries.length) return base;
  const owners = new Map();
  for (const entry of glossary.entries) {
    for (const term of new Set([entry.term, ...entry.aliases])) {
      const low = term.toLowerCase();
      const list = owners.get(low) || [];
      if (!list.includes(entry)) list.push(entry);
      owners.set(low, list);
    }
  }
  const triggers = [];
  for (const [low, list] of owners) {
    if (list.length !== 1 || list[0].term.toLowerCase() === low) continue;
    triggers.push({ trigger: low, low, canonical: list[0].term, expansions: [list[0].term],
      isAscii: /^[a-z0-9 _.-]+$/.test(low) });
  }
  triggers.sort((a, b) => b.low.length - a.low.length);
  triggers.push(...(base?.triggers || []).filter(({ low }) => !owners.has(low)));
  return { triggers, size: triggers.length };
}

export function formatGlossaryHistory(glossary, entries, query = "") {
  if (!glossary) return "";
  const projectKey = normalizeProjectKey(glossary.project);
  const matches = new Set(matchGlossary(glossary, query).map(({ term }) => term));
  const records = entries.filter((entry) => entry.glossaryTerm && entry.glossaryPath === glossary.path
    && entry.verified && entry.status === "active" && !entry.private && memoryProjectKey(entry) === projectKey
    && (!query || matches.has(entry.glossaryTerm) || entry.glossaryTerm.toLowerCase() === String(query).trim().toLowerCase()));
  const lines = ["已批准的术语变更（按批准时间）："];
  let size = lines[0].length;
  for (const entry of records.sort((a, b) => String(b.verifiedAt).localeCompare(String(a.verifiedAt)))) {
    const evidence = /^\[\[[^\]]+\]\]/.exec(entry.sources[0] || "")?.[0];
    const line = `- ${entry.verifiedAt || entry.date} · ${entry.glossaryTerm}：${entry.glossaryBefore || "（新增）"} → ${entry.text}${evidence ? ` · ${publicSourceLink(evidence)}` : ""}`;
    if (size + line.length + 1 > 5500) break;
    lines.push(line);
    size += line.length + 1;
  }
  if (lines.length - 1 < records.length) lines.push("（其余历史已达输出预算，可按术语缩小范围。）");
  return lines.length > 1 ? lines.join("\n") : "";
}
