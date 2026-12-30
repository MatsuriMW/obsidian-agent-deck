import fs from "fs";
import path from "path";
import { fencedLines } from "../core/outline.js";
import { isPrivateFrontmatter, isPathExcluded } from "../core/memory-query-core.js";
import { t } from "../i18n.js";
import { SKILL_DIR, cardPathOf, readFrontmatter, splitCard } from "../infra/skill-cards.js";

const SKILLS_START = "<!-- agent-deck:skills:start -->";
const SKILLS_END = "<!-- agent-deck:skills:end -->";

function withoutManagedSkills(text) {
  const lines = String(text || "").split(/\r?\n/);
  const fenced = fencedLines(lines);
  const start = lines.findIndex((line, i) => !fenced.has(i) && line === SKILLS_START);
  const end = lines.findIndex((line, i) => i > start && !fenced.has(i) && line === SKILLS_END);
  if (start >= 0 && end > start) lines.splice(start, end - start + 1);
  const unfenced = fencedLines(lines);
  return lines.filter((line, i) => unfenced.has(i) || !/^(?:使用技能：|Use the skill: )[^\n]+）——先读这个文件，按其中流程执行。$/.test(line)).join("\n");
}

export function skillLinkTargets(text) {
  const lines = String(text || "").split(/\r?\n/);
  const fenced = fencedLines(lines);
  const plain = lines.map((line, i) => fenced.has(i) ? "" : line.replace(/(`+).*?\1/g, "")).join("\n");
  return [...plain.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)].map((m) => m[1].trim());
}

function skillCardName(ref) {
  const name = ref.replace(/^技能\//, "").replace(/\.md$/i, "").trim();
  return name && !name.includes("\\") && !name.split("/").some((segment) => !segment || segment === "." || segment === "..") && name !== "索引" ? name : "";
}

export function requestedSkillCards(app, { sourcePath = "", task = "", draft = "" } = {}) {
  const vault = app?.vault;
  const { body } = splitCard(draft);
  const preferred = skillLinkTargets(readFrontmatter(draft).skill).filter((target) => target.startsWith("技能/"));
  const selected = new Map();
  for (const ref of preferred.length ? preferred : skillLinkTargets(draft ? withoutManagedSkills(body) : task)) {
    const name = skillCardName(ref);
    if (!name || selected.has(name)) continue;
    const cardPath = `${SKILL_DIR}/${name}.md`;
    const file = vault?.getAbstractFileByPath?.(cardPath);
    if (!ref.startsWith("技能/")) {
      if (!file || ref.includes("/")) continue;
      const note = app.metadataCache?.getFirstLinkpathDest?.(ref, sourcePath);
      if (note && note.path !== cardPath) continue;
    }
    selected.set(name, { name, cardPath, file });
  }
  return [...selected.values()];
}

function cardExcerpt(raw, maxChars) {
  const body = splitCard(raw).body.trim()
    .replace(/^# [^\n]+\s*/, "")
    .replace(/^## 怎么用\s*\n(?=- 委派时：在派发草稿)/m, "")
    .replace(/^- (?:委派时：在派发草稿 frontmatter 写|Agent 拿到的是上面的|卡片正文随委派发送。).*$/gm, "")
    .trim();
  if (body.length <= maxChars) return { text: body, omitted: false };
  const lines = body.split("\n");
  const fenced = fencedLines(lines);
  let end = 0, chars = 0;
  for (let i = 0; i < lines.length && chars + lines[i].length + 1 <= maxChars; i++) {
    chars += lines[i].length + 1;
    if (!fenced.has(i)) end = i + 1;
  }
  const text = end ? lines.slice(0, end).join("\n") : fenced.has(0) ? "" : lines[0].slice(0, maxChars);
  return { text: text.trimEnd(), omitted: true };
}

export async function renderSkillCards(app, options = {}) {
  const { localFiles = false, excludedDirs = [] } = options;
  const rows = [];
  for (const card of requestedSkillCards(app, options)) {
    if (isPathExcluded(card.cardPath, excludedDirs)) continue;
    if (rows.length >= 4) {
      rows.push(t("其余技能卡已达发送上限，可分次委派。"));
      break;
    }
    let raw = "";
    if (card.file) {
      try { raw = await app.vault.read(card.file); } catch { /* The preview reports unreadable cards. */ }
    }
    if (isPrivateFrontmatter(raw)) continue;
    const skillPath = cardPathOf(raw);
    let usable = false;
    if (localFiles && path.isAbsolute(skillPath) && /^SKILL\.md$/i.test(path.basename(skillPath))) {
      try { usable = fs.statSync(skillPath).isFile(); } catch { /* Local install may have been removed. */ }
    }
    const { text, omitted } = cardExcerpt(raw, 650);
    const details = [
      usable ? t("先读取本机技能文件：{path}", { path: skillPath }) : "",
      text,
      omitted ? t("卡片正文已截取。") : "",
      !usable ? (text ? t("此目标仅收到上述卡片内容。") : t("技能卡不可读取或为空。")) : "",
    ].filter(Boolean);
    rows.push([`### ${card.name}`, ...details].join("\n"));
  }
  return rows.length ? [SKILLS_START, t("本次委派的技能卡"), ...rows, SKILLS_END].join("\n\n") : "";
}

export function replaceSkillCardSection(prompt, section) {
  const clean = withoutManagedSkills(prompt).trim();
  return [section, clean].filter(Boolean).join("\n\n");
}
