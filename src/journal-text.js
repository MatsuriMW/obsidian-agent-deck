// Pure text extraction, title summarization, conclusion heuristics, and progress parsing for journals.
// Depends only on outline.js and summary-links.js.

import { TASK_KWS, fencedLines } from "./outline.js";
import { formatSummaryLinks } from "./summary-links.js";

const TIME_SPAN_PREFIX_RE = /^(\d{1,2})[:：](\d{2})(?:\s*[-–~～到至]\s*(\d{1,2})[:：](\d{2}))?\s*/;
export const TIME_RANGE_PREFIX_RE = /^(\d{1,2})[:：](\d{2})\s*[-–~～到至]\s*(\d{1,2})[:：](\d{2})\s*/;

const BLOCK_ID_RE = /\s+\^([A-Za-z0-9-]+)\s*$/;
export function blockIdOf(line) {
  const m = BLOCK_ID_RE.exec(String(line || ""));
  return m ? m[1] : "";
}
export function stripBlockId(s) {
  return String(s || "").replace(BLOCK_ID_RE, "").trimEnd();
}

const PIN_MARKER = "<!-- ad-pin -->";
export const PIN_MARKER_RE = /(?:^|[ \t]+)<!--\s*ad-pin\s*-->/i;
export function hasPinMarker(line) { return PIN_MARKER_RE.test(String(line || "")); }
export function stripPinMarker(line) {
  return String(line || "").replace(/[ \t]*<!--\s*ad-pin\s*-->[ \t]*/gi, " ").replace(/[ \t]+(\^[A-Za-z0-9-]+\s*)$/, " $1").trimEnd();
}
export function togglePinMarker(line) {
  const s = String(line || "");
  if (hasPinMarker(s)) return stripPinMarker(s);
  const m = /\s+(\^[A-Za-z0-9-]+)\s*$/.exec(s);
  return m ? `${s.slice(0, m.index).trimEnd()} ${PIN_MARKER} ${m[1]}` : `${s.trimEnd()} ${PIN_MARKER}`;
}

export const RECORD_PROVENANCE_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->/g;
export const RECORD_PROVENANCE_LINE_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->[ \t]*\r?$/;
export const RECORD_PROVENANCE_TEST_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->/;

const TASK_KW_LEAD_RE = new RegExp(`^\\s*(?:${TASK_KWS})\\s+`, "i");
const TASK_KW_BULLET_LEAD_RE = new RegExp(`^\\s*(?:[-*+]\\s+)?(?:${TASK_KWS})\\s+`, "i");
export function stripTaskKeyword(raw, { allowBullet = false } = {}) {
  return String(raw || "").replace(allowBullet ? TASK_KW_BULLET_LEAD_RE : TASK_KW_LEAD_RE, "");
}

export function stripInlineTitleMarkup(raw, { stripHash = false } = {}) {
  return String(raw || "")
    .replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replace(stripHash ? /[*_`~#]/g : /[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const CONCLUSION_LINE_TEST_RE = /^[-*+]\s+(?:💬(?=\s|$)|(?:第\d+轮|Round\s+\d+)[：:])/;
const CONCLUSION_LINE_STRIP_RE = /^[-*+]\s+(?:💬\s+(?:(?:第\d+轮|Round\s+\d+)[：:]\s*)?|💬\s*|(?:第\d+轮|Round\s+\d+)[：:]\s*)/;

export function extractConclusionBody(line) {
  const s = String(line || "").trim();
  if (!CONCLUSION_LINE_TEST_RE.test(s)) return "";
  return stripPinMarker(s.replace(CONCLUSION_LINE_STRIP_RE, "").replace(RECORD_PROVENANCE_RE, "")).trim();
}

// 把原始会话标题或首句提示词浓缩成简洁的任务标题（去掉路径、链接、口水前缀和过长从句）
export function summarizeAutoTitle(raw, max = 22) {
  let s = stripTaskKeyword(
    stripBlockId(String(raw || ""))
      .replace(/[\r\n←`*=~[\]|]/g, " ")
      .replace(/^🤖\s*/, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""),
  )
    .replace(/^🤖\s*/, "")
    .replace(TIME_SPAN_PREFIX_RE, "")
    .replace(/^🤖\s*/, "")
    .replace(/Files mentioned by the user:\s*(?:##\s*\S+\s*)*/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/[^\s/，,。；;）)]+(?:\/[^\s/，,。；;）)]+)*\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#][^\s，,。；;）)]*)?(?=$|[\s，,。；;）)])/gi, " $1 ")
    .replace(/https?:\/\/[^\s，,。；;）)]+/gi, " ")
    .trim();

  const pathMatch = /(?:\/Users\/|~\/|[A-Za-z]:[\\/])(?:(?:[^\s/\\]|\\ )+[\\/])*([A-Za-z0-9._\u4e00-\u9fa5-]+)[\\/]?/.exec(s);
  const pathBase = pathMatch ? pathMatch[1] : "";
  s = s
    .replace(/(?:仓库|项目|目录|路径|位置|文件)[：:]\s*(?:\/Users\/|~\/|[A-Za-z]:[\\/])(?:[^\s，,。；;）)]|\\ )+/g, " ")
    .replace(/(?:\/Users\/|~\/|[A-Za-z]:[\\/])(?:[^\s，,。；;）)]|\\ )+/g, " ")
    .replace(/[（(][^）)]{14,}[）)]/g, " ")
    .replace(/[，,。；;]\s*(?:位置在|路径在|目录在|地址在|文件在|它位于|位于|顺着|有问题问我).*$/i, "")
    .replace(/^(?:你好|哈喽|嗨|请问|麻烦|请帮我|帮我|请你|我想让你|我想|我要|咱们|我们|现在|再|先|顺便|另外|还有)(?:先|再)?(?:把|给|对)?\s*/i, "")
    .replace(/^(?:继续)?(更新|修改|调整|优化|整理|检查|修复|排查|查看|看看|处理|实现|重构|分析)一下\s*/i, "$1")
    .replace(/这个\s*(?:obsidian\s*)?插件/gi, "插件")
    .replace(/(\d)[:：](\d)/g, "$1.$2")
    .replace(/\s+/g, " ")
    .replace(/^[，,。；;：:、\s]+|[，,。；;：:、….\s]+$/g, "")
    .trim();

  const clauses = s.split(/[。！？；!?;]|，(?=.{6,})/).map((c) => c.trim()).filter(Boolean);
  if (clauses.length > 1 && [...clauses[0]].length >= 4) {
    s = clauses[0].replace(/^(?:关于|对于)\s*/, "").trim();
  }
  if (!s && pathBase) s = `整理 ${pathBase}`;
  if (!s) s = "整理会话";
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max).join("").replace(/[，,。；;：:、\s]+$/, "").trim() : s;
}

const INVALID_WIKI_CHARS_RE = /[[\]|#^\\/:*?"<>\r\n]/;

function unwrapWikiProject(project = "") {
  const raw = String(project || "").replace(/\s+/g, " ").trim();
  const m = /^\[\[([^[\]|#\n]+?)(?:\|[^[\]\n]+)?\]\]$/.exec(raw);
  return (m ? m[1] : raw).trim();
}

function prefixAutoTitle(title, project = "", { wikiLink = false } = {}) {
  const body = String(title || "").trim();
  const proj = unwrapWikiProject(project);
  if (!body || !proj) return body;
  const esc = proj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = body.replace(new RegExp(`^(?:\\[\\[)?${esc}(?:\\]\\])?\\s*->\\s*`), "").trim();
  const head = wikiLink && !INVALID_WIKI_CHARS_RE.test(proj) ? `[[${proj}]]` : proj;
  return `${head} -> ${stripped || body}`;
}

export function boldAutoTitle(title) {
  const s = String(title || "").trim();
  if (!s) return "";
  const m = /^\*\*([\s\S]+)\*\*$/.exec(s);
  if (m && !m[1].includes("**")) return s;
  return `**${s}**`;
}

export function formatProjectAutoTitle(raw, project = "", max = 22, { wikiLink = false } = {}) {
  const proj = unwrapWikiProject(project);
  let s = stripBlockId(String(raw || ""))
    .replace(/^🤖\s*/, "")
    .replace(TIME_SPAN_PREFIX_RE, "")
    .replace(/^🤖\s*/, "")
    .replace(/^\*\*([\s\S]+)\*\*$/, "$1")
    .trim();
  if (proj) {
    const esc = proj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`^(?:\\[\\[)?${esc}(?:\\]\\])?\\s*->\\s*`), "").trim();
  }
  const body = summarizeAutoTitle(s, max);
  return proj ? prefixAutoTitle(body, proj, { wikiLink }) : body;
}

const AUTO_LOG_LINE_RE = /^(\s*[-*+]\s+(?:(?:[A-Z]{2,12}|\[[^\]]\])\s+)?(?:(?:\*\*\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?\*\*|\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?)\s+)?🤖\s*(?:\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?\s+)?)(.+?)((?:\s+\^[A-Za-z0-9-]+)?\s*)$/;
const AUTO_PROJ_SPLIT_RE = /^([^[\]|#^\\/:*?"<>\r\n]+?)\s*->\s*(.+)$/;

// 给日记中已有的 AI 自动记录（含 🤖）统一把「项目 -> 任务名」补成「[[项目]] -> 任务名」，
// 保留粗体 **...**、时段与 ^blockId；跳过 frontmatter、代码块、注释与普通手写行。
export function wikifyAutoLogProjects(text) {
  const raw = String(text || "");
  if (!raw.includes("🤖") || !raw.includes("->")) return { text: raw, changed: false, count: 0 };
  const crlf = /\r\n/.test(raw);
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (/^(?:---|\.\.\.)\s*$/.test(lines[i])) { start = i + 1; break; }
    }
  }
  let fence = "";
  let commentClose = "";
  let count = 0;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fence) fence = fm[1][0];
      else if (fm[1][0] === fence) fence = "";
      continue;
    }
    if (fence) continue;
    const hidden = commentClose;
    for (const [m] of line.matchAll(/<!--|-->|%%/g)) {
      if (commentClose) {
        if (m === commentClose) commentClose = "";
      } else if (m === "<!--" || m === "%%") commentClose = m === "<!--" ? "-->" : "%%";
    }
    if (hidden || !line.includes("🤖") || !line.includes("->")) continue;
    const m = AUTO_LOG_LINE_RE.exec(line);
    if (!m) continue;
    const [, lead, rest, tail] = m;
    const bold = rest.startsWith("**") && rest.endsWith("**") && rest.length > 4 && !rest.slice(2, -2).includes("**");
    const inner = bold ? rest.slice(2, -2).trim() : rest.trim();
    const pm = AUTO_PROJ_SPLIT_RE.exec(inner);
    if (!pm) continue;
    const proj = pm[1].trim();
    const task = pm[2].trim();
    if (!proj || !task) continue;
    const nextInner = `[[${proj}]] -> ${task}`;
    const nextRest = bold ? `**${nextInner}**` : nextInner;
    const nextLine = `${lead}${nextRest}${tail}`;
    if (nextLine !== line) {
      lines[i] = nextLine;
      count++;
    }
  }
  if (!count) return { text: raw, changed: false, count: 0 };
  const joined = lines.join("\n");
  return { text: crlf ? joined.replace(/\n/g, "\r\n") : joined, changed: true, count };
}

// 会话的一条回复压成一行能放进日记的字：代码块、标题、列表符号去掉；会在库里生出东西的写法转义掉；太长在句子结尾截断
export function resultText(raw, max = 200) {
  let t = String(raw || "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, " ")
    .replace(/\d{12,}/g, "…")
    .replace(/\s+/g, " ").trim();
  const cap = Math.max(20, +max || 200);
  if ([...t].length > cap) {
    const cut = [...t].slice(0, cap).join("");
    const stop = Math.max(...["。", "！", "？", "；", ". ", "! ", "? "].map((c) => cut.lastIndexOf(c)));
    t = (stop > cap * 0.5 ? cut.slice(0, stop + 1) : cut).trim() + "…";
  }
  return t.replace(/\[\[/g, "\\[\\[").replace(/(^|[^\w&\\])#(?=[^\s#])/g, "$1\\#").replace(/==/g, "\\=\\=").replace(/%%/g, "\\%\\%").replace(/\$/g, "\\$").replace(/</g, "\\<").replace(/\s\^(?=[A-Za-z0-9-]+$)/, " \\^");
}

const MEMORY_CITATION_OPEN = "<oai-mem-citation>";
const MEMORY_CITATION_CLOSE = "</oai-mem-citation>";

// Client metadata is meaningful in the original transcript, but is not a
// reply or a conclusion. Limit cleanup to known standalone markers.
export function isReplyMetadataLine(raw) {
  const line = String(raw || "").trim().replace(/^\\+(?=<)/, "");
  return line === MEMORY_CITATION_OPEN || line === MEMORY_CITATION_CLOSE
    || /^::browser-complete\{title="[^"\r\n]*"\}$/.test(line);
}

export function stripReplyMetadata(raw) {
  const text = String(raw || "");
  if (!text.includes("oai-mem-citation>") && !text.includes("::browser-complete{")) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const fenced = fencedLines(lines);
  const kept = [];
  let citationEnd = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!fenced.has(i) && line === MEMORY_CITATION_CLOSE) citationEnd = i;
    if (!fenced.has(i) && line === MEMORY_CITATION_OPEN && citationEnd > i
      && lines.slice(i + 1, citationEnd).find((value) => value.trim())?.trim() === "<citation_entries>") {
      while (kept.length && kept.at(-1).index < citationEnd) kept.pop();
      citationEnd = -1;
      continue;
    }
    if (fenced.has(i) || !isReplyMetadataLine(line)) kept.push({ index: i, text: lines[i] });
  }
  return kept.reverse().map(line => line.text).join(eol);
}

// 摘要截短时保留完整链接目标。
export function summaryText(raw, max = 200) {
  return formatSummaryLinks(stripReplyMetadata(raw), text => resultText(text, max));
}

// 喂给总结模型的回复采样：过长时保留开头结论段与末尾验证落点，避免只切尾巴漏掉开头判断。
export function sampleReplyForSummary(raw, { head = 700, tail = 1000 } = {}) {
  const text = stripReplyMetadata(raw)
    .replace(/\d{12,}/g, "…")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return "";
  const chars = [...text];
  if (chars.length <= head + tail) return text;
  const front = chars.slice(0, head).join("").trim();
  const back = chars.slice(-tail).join("").trim();
  return `${front}\n……（中略）……\n${back}`;
}

// 去掉回复里的代码块、表格、标题与列表符号，只留下能当摘要的正文。
const cleanReply = (source) => String(source || "")
  .replace(/```[\s\S]*?(?:```|$)/g, " ")
  .replace(/^\s*\|.*\|\s*$/gm, " ")
  .replace(/^\s{0,3}#{1,6}\s+/gm, "")
  .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
  .replace(/^\s*>\s?/gm, "")
  .replace(/\*\*([^*]+)\*\*/g, "$1")
  .replace(/\d{12,}/g, "…")
  .trim();

// 取一段文字的第一句完整的话（至少 6 个字之后的句号/叹号/问号/分号）
const firstSentence = (pick, max) => {
  const sentMatch = /^(.{6,}?[。！？；!?;])(?:\s|$)/.exec(pick);
  return resultText(sentMatch ? sentMatch[1] : pick, max);
};

// 提取一轮回复的一句话结论：优先取明确总结句或首句。
export function oneSentenceConclusion(raw, max = 90) {
  return formatSummaryLinks(stripReplyMetadata(raw), source => {
    const cleaned = cleanReply(source);
    if (!cleaned) return "";
    const lines = cleaned.split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const pick = lines.find((l) => /^(?:结论|总结|核心结论|一句话总结|已完成|已修复|已更新|已实现|原因|问题在于|搞定|改好)[：:，,\s]/.test(l))
      || lines.find((l) => l.length >= 6 && !/^(?:好的|收到|明白|没问题|我来|让我|先看)[，。！!,.]*$/.test(l))
      || lines[lines.length - 1]
      || cleaned;
    return firstSentence(pick, max);
  });
}

// 显式写出来的结论段；「综上」「最终」这类过渡词保留，`结论：` 这类字段名去掉（调用方自己会带字段名）。
const CONCLUSION_LABEL_RE = /^(?:结论|总结|核心结论|一句话总结|结果)[：:]\s*/;
const CONCLUSION_MARK_RE = /^(?:结论|总结|核心结论|一句话总结|综上|总之|最终|结果|复盘)[：:，,\s]/;
// 知识问答里「把判断说出来」的段落，比结尾那句更像结论。
const CLAIM_MARK_RE = /^(?:先说结论|先说答案|简单说|说白了|直说|推荐|建议|结论|答案|总结|小结|一句话|核心|关键在于|本质上|归根结底|所以|因此|总的来说|我认为|我的判断|答案是)/;
// 收尾客套和下一步计划不是「这一轮做成了什么」，不能当结论。
const NEXT_STEP_RE = /^(?:要不要|要的话|需要我|需不需要|我可以|我可以帮你|下一步|接下来|之后|如果(?:你)?(?:想|需要|要|希望|愿意)|随时|有需要|先这样|你看|你只需|说一声|告诉我|回我)/;
// 顺口补充、题外话：话题相关但不是这一轮的结论。
const TANGENT_RE = /^(?:顺带|顺带一句|另外|补充|补充一句|说到|题外话|btw|注[：:]|提醒|附[：:])/i;
// 未验证 / 风险 / 限制这类段落是提醒，不是结论。
const CAVEAT_RE = /^(?:没有验证|没验证|尚未验证|未验证|没有测|没测|尚未测|未测|风险|注意|限制|前提|可选|备选|待办|todo)/i;
// 一句话少于这么多个字，多半是「尚未发布」「待验证」这种残句，单独当结论没有信息量。
const TAIL_MIN_CHARS = 4;

// Markdown 标题去掉 `#` 之后只剩一行短语，不是结论。
const isHeading = (s) => /^(?:[一二三四五六七八九十]+[、.]|[（(]?[一二三四五六七八九十0-9]+[）)]|第[一二三四五六七八九十]+[、章节部分])/.test(s)
  || ([...s].length <= 10 && !/[。！？，,；;]/.test(s));

const isNoise = (text) => {
  const s = String(text || "").trim();
  if (!s) return true;
  if (/[？?]$/.test(s)) return true;
  if (NEXT_STEP_RE.test(s) || TANGENT_RE.test(s) || CAVEAT_RE.test(s)) return true;
  if (isHeading(s)) return true;
  return /^(?:好的|收到|明白|没问题|我来|让我|先看|稍等)[，。！!,.]*$/.test(s);
};

const usableTail = (sentence) => {
  const s = String(sentence || "").trim();
  if ([...s].length < TAIL_MIN_CHARS) return false;
  return !isNoise(s);
};

// 这一轮是「知识问答」还是「改东西」。
// 先看用户是在派活还是在提问（指令 > 提问 > 回复特征），拿不准按 coding（短记录）。
const DIRECTIVE_RE = /(?:^|[，。；:：])\s*(?:请|帮我|麻烦|你|先|能|可以|可否)?\s*[^，。；:：]{0,10}?(?:发|改|修|加|删|做|写|跑|装|实现|部署|查|检查|优化|补|拉|提交|生成|换成)/;
const ASK_QUESTION_RE = /[？?]\s*$|吗\s*$|(?:为什么|为何|是什么|什么是|怎么|如何|区别|原理|本质|机制|是否|有没有|能不能|可不可以)/;
// 回复里只有这些才是「真的动手」的证据；中文动词（改完、修好）在问答里也常见，不能当证据。
const CODE_EVIDENCE_RE = /```|(?:^|\s)(?:npm|pnpm|yarn|git|node|obsidian)\s|\bsrc[\\/]|\.(?:js|mjs|ts|tsx|json|css)\b|\/Users\/|~\/|[A-Za-z]:[\\/]|(?:测试通过|构建通过|已提交)/;

export function conclusionKind(ask = "", said = "") {
  const question = String(ask || "").trim();
  const reply = String(said || "");
  if (!question) return "code";
  if (DIRECTIVE_RE.test(question)) return "code";
  if (ASK_QUESTION_RE.test(question)) return "qa";
  if (CODE_EVIDENCE_RE.test(reply)) return "code";
  return "code";
}

// 把一处回复按句切分，保留标点贴在句尾。
export const sentences = (text) => String(text || "").split(/(?<=[。！？；!?;])/).map((s) => s.trim()).filter(Boolean);

// 结论取「最后的落点」而不是开头：显式结论段 → 短回复原样 → 从结尾往前找第一句不像收尾客套的话。
export function conclusionSentence(raw, max = 90) {
  return formatSummaryLinks(stripReplyMetadata(raw), source => {
    const cleaned = cleanReply(source);
    if (!cleaned) return "";
    const lines = cleaned.split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    const flat = lines.join(" ").trim();
    const marked = lines.find((l) => CONCLUSION_MARK_RE.test(l));
    if (marked) return firstSentence(marked.replace(CONCLUSION_LABEL_RE, ""), max);
    // 只有一个自然段、而且整段放得进这条记录：开头就是全部内容，没必要再切。
    if (lines.length <= 1 && [...flat].length <= max) return resultText(flat, max);
    // 只看最后几段，避免一路往上游走到开头那段铺垫；整段是提醒 / 客套就跳过它。
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      if (isNoise(lines[i])) continue;
      const tail = sentences(lines[i]).reverse().find(usableTail);
      if (tail) return resultText(tail, max);
    }
    // 全程都在说客套和下一步：退回最后一段，至少是这一轮最新的状态。
    return firstSentence(lines[lines.length - 1], max);
  });
}

// 知识问答的结论可以长一点：取最后一段说得清楚的判断；段落太短就把上一段带上。
export function answerConclusion(raw, max = 160) {
  return formatSummaryLinks(stripReplyMetadata(raw), source => {
    const cleaned = cleanReply(source);
    if (!cleaned) return "";
    const paras = cleaned.split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (!paras.length) return "";
    if (paras.length === 1) return resultText(paras[0], max);
    // 「推荐」「所以」「答案是」这段才是判断本身，比结尾那句更值得记。
    const marked = [...paras].reverse().find((p) => CLAIM_MARK_RE.test(p) && [...p].length >= 20);
    let pick = marked || "";
    if (!pick) {
      for (let i = paras.length - 1; i >= Math.max(0, paras.length - 5); i--) {
        if (isNoise(paras[i])) continue;
        pick = paras[i];
        break;
      }
    }
    if (!pick) pick = paras[paras.length - 1];
    // 段内的题外话、追问、客套整句去掉，别让「顺带一句…」混进结论。
    const kept = sentences(pick).filter((x) => !isNoise(x));
    if (kept.length) pick = kept.join(" ");
    // 只有「顺出来的一小截」才补上一段；显式判断句本身就是结论，不用再拼。
    if (!marked && [...pick].length < 60) {
      for (let i = paras.indexOf(pick) - 1; i >= 0 && i >= paras.length - 6; i--) {
        if (isNoise(paras[i]) || [...paras[i]].length < 15) continue;
        pick = `${paras[i]} ${pick}`.trim();
        if ([...pick].length >= 60) break;
      }
    }
    return resultText(pick, max);
  });
}

// Preserve code contents in detailed excerpts while keeping a single foldable list record.
export const detailExcerpt = (raw, max) => resultText(stripReplyMetadata(raw).replace(/^\s*(?:`{3,}|~{3,})[^\n]*$/gm, ""), max);

// 标准记录只要一句话：取收尾那句，避免把整段塞进一行。
export const tailSentence = (raw, max) => {
  const text = stripReplyMetadata(raw);
  const parts = sentences(text);
  return resultText(parts[parts.length - 1] || text, max);
};

// Journal detail uses one sentence even when Chinese punctuation has no following space.
export const recordSentence = (raw, max) => {
  return formatSummaryLinks(raw, masked => {
    const text = oneSentenceConclusion(masked, max);
    return text.match(/^.*?[。！？；!?;]/)?.[0] || text;
  });
};

const PROG_CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const PROG_END_LOOKAHEAD = "(?=$|[\\s）)】\\]，,。.;；·])";
const PROG_PCT_MATCH_RE = new RegExp(`(?:^|[\\s（(【\\[,，·\\-–—])((?:进度\\s*[:：]?\\s*)?(\\d{1,3})\\s*[%％])${PROG_END_LOOKAHEAD}`);
const PROG_PREFIX_FRAC_MATCH_RE = new RegExp(`(?:进度\\s*[:：]?\\s*)((\\d{1,2})\\s*\\/\\s*(\\d{1,2}))${PROG_END_LOOKAHEAD}`);
const PROG_FRAC_MATCH_RE = new RegExp(`(?:^|[\\s（(【\\[,，·])((\\d{1,2})\\s*\\/\\s*(\\d{1,2}))${PROG_END_LOOKAHEAD}`);
const PROG_CN_FRAC_MATCH_RE = /(?:进度\s*[:：]?\s*)?([一二两三四五六七八九十]+)分之([一二两三四五六七八九十]+)/;
const PROG_HALF_MATCH_RE = new RegExp(`((?:做了|完成了?)?一半)${PROG_END_LOOKAHEAD}`);

/** Extract explicit task progress (`40%`, `1/3`, `三分之一`, `一半`) ignoring code, comments, and wikilinks. */
export function extractTaskProgress(raw) {
  const cleaned = stripBlockId(String(raw || ""))
    .replace(/`[^`]*`/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/%%[^%]*?%%/g, " ")
    .replace(/!?\[\[[^\]]*\]\]/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ");
  let m = PROG_PCT_MATCH_RE.exec(cleaned);
  if (m && Number(m[2]) >= 0 && Number(m[2]) <= 100) {
    return { pct: Math.round(Number(m[2])), raw: m[1].trim() };
  }
  m = PROG_PREFIX_FRAC_MATCH_RE.exec(cleaned);
  if (m) {
    const a = Number(m[2]), b = Number(m[3]);
    if (b >= 1 && b <= 99 && a >= 0 && a <= b) {
      return { pct: Math.round((a / b) * 100), raw: m[0].trim() };
    }
  }
  m = PROG_FRAC_MATCH_RE.exec(cleaned);
  if (m) {
    const a = Number(m[2]), b = Number(m[3]);
    if (b >= 2 && b <= 10 && a >= 0 && a <= b) {
      return { pct: Math.round((a / b) * 100), raw: m[1].trim() };
    }
  }
  m = PROG_CN_FRAC_MATCH_RE.exec(cleaned);
  if (m) {
    const b = PROG_CN_NUM[m[1]], a = PROG_CN_NUM[m[2]];
    if (b > 0 && a >= 0 && a <= b) {
      return { pct: Math.round((a / b) * 100), raw: m[0].trim() };
    }
  }
  m = PROG_HALF_MATCH_RE.exec(cleaned);
  if (m) {
    return { pct: 50, raw: m[1].trim() };
  }
  return null;
}
