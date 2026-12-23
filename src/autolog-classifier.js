// Agent Deck — AutoLog LLM session classification, prompt construction, and local fallback.

import { AGENTS } from "./constants.js";
import { getAgentCapability } from "./agent-registry.js";
import * as J from "./journal.js";
import { resolveSessionDisplayTitle } from "./core/session-title-core.js";
import { runJournalModel, safeLabel } from "./llm.js";
import { t } from "./i18n.js";
import { condenseUserPrompt } from "./core/prompt-text.js";
import {
  resolveConclusionConfig,
  prepareReplyForSummary,
  prepareTaskForSummary,
  conclusionGuidanceForAutoLog,
  fallbackConclusion,
} from "./conclusion.js";

const agentName = (id) => AGENTS[id]?.short || id;

export async function classifyAutoLogSessions(autoLog, items, open, { fallback = false, automatic = true } = {}) {
  const { codeMax, qaMax } = resolveConclusionConfig(autoLog.cfg);
  const blocks = items.map(({ x, active }, i) => {
    const meta = autoLog.usage.meta.get(x.sid) || {};
    const last = prepareReplyForSummary(meta.lastText || "", { head: 600, tail: 900 });
    const opening = prepareTaskForSummary(x.text || "", { head: 300, tail: 200 });
    return [`#s${i + 1} [${agentName(x.agent)}] 标题：${x.title || "（没有）"}；累计 ${x.min} 分钟；现在：${active ? "还在进行" : "已经停了"}`,
      opening ? `开头说的：${opening}` : "",
      last ? `最后一条回复：${last}` : ""].filter(Boolean).join("\n");
  });
  const prompt = [
    "下面是用户今天和 AI 助手的几个工作会话，以及他今天日记里还没做完的任务行。请把每个会话整理成高信息密度的任务记录（自动过滤用户话语中的口语废话、语气词与寒暄，只记录事实、动作与结论，且不要在正文中重复写日期）。",
    "",
    "【日记里还没做完的任务行】（编号: 状态 文字）",
    open.length ? open.map((i, n) => `${n + 1}: ${i.doing ? "DOING" : i.paused ? "PAUSED" : "TODO"} ${J.workKey(i.label)}`).join("\n") : "（没有）",
    "",
    "【会话】",
    blocks.join("\n\n"),
    "",
    "只输出一个 JSON 数组，每个会话一项，不要解释、不要代码块：",
    '[{"id":"s1","label":"…","slug":"journal-cleanup","kind":"code","summary":"…","match":null,"done":false,"todos":[],"skip":false}]',
    "字段：",
    "- label：这件事是什么，不超过 18 个字的中文总结标题（动词开头，高信息密度概括核心任务，过滤口语废话，不要照抄原话、路径、链接或日期，不要带时间、时长、状态词和标点结尾）。",
    "- slug：label 对应的一两个简短英文关键词，用小写英文字母、数字和短横线，每词不超过 16 个字符，例如 journal-cleanup；用于首次创建定位标识。",
    "- kind：这一轮在改代码、跑命令、动文件填 code；在解释概念、回答知识问题填 qa。拿不准填 code。",
    conclusionGuidanceForAutoLog(autoLog.cfg),
    "- match：只有当上面某一行写的就是「这个会话里 AI 在替用户做的那件工作本身」时，才填那一行的编号。那一行如果是留给用户本人的动作（看一眼、看效果、确认、拍板、自己跑命令、发出去、阅读之类），哪怕话题一样也不能匹配，填 null。拿不准一律填 null。",
    "- done：只对已经停了的会话有意义。最后的回复明确表明这件事整个做完了，填 true；做到一半、还在等用户、报错没解决、说了以后再继续，都填 false。",
    "- todos：只在会话已经停了时填。回复里明确说了要用户本人去做或拍板的事，每条不超过 30 个字，最多 1 条，只列不做就卡住的那一件；没有就是空数组。上面任务行里已经有意思相同的就不要再列。",
    "- skip：一两句闲聊或问答、没有实际做事的会话填 true。",
  ].join("\n");
  const pickFallbackPromptText = (rawText = "") => {
    const segments = String(rawText || "").split(" / ").map((seg) => condenseUserPrompt(seg)).filter(Boolean);
    if (!segments.length) return "";
    const pathOrHexOnly = (s) => {
      const stripped = s.replace(/@?(?:\/Users\/|~\/|(?<![A-Za-z0-9])[A-Za-z]:(?:\\|\/(?!\/)))(?:[^\s，,。；;）)]|\\ )+/g, " ").trim();
      return !stripped || /^[0-9a-f]{24,}$/i.test(stripped);
    };
    return segments.find((seg) => !pathOrHexOnly(seg)) || segments[0];
  };
  const buildFallback = () => {
    for (const { x } of items) {
      const meta = autoLog.usage.meta.get(x.sid) || {};
      const proj = autoLog.projectOf(x);
      const promptText = pickFallbackPromptText(x.text || "");
      const skipProjectTitle = getAgentCapability(x.agent).allowTitleFallbackOnNoProject && x.title === proj;
      const rawLabel = resolveSessionDisplayTitle(
        skipProjectTitle ? { ...x, title: "" } : x,
        {
          usage: autoLog.usage,
          meta,
          autoTitles: autoLog.cfg?.menuBarAutoTitles,
          fallbackPrompt: promptText,
          max: 120,
          preferUsage: true,
        },
      );
      const rules = autoLog.rules();
      const label = String(rawLabel || "").trim() ? J.formatProjectAutoTitle(rawLabel, proj, rules.titleMax, { wikiLink: rules.projectWikiLink }) : "";
      const { kind, result: summary } = fallbackConclusion({ ask: x.text || promptText || "", said: meta.lastText || "", cfg: autoLog.cfg });
      if (label) out.set(x.sid, { label, proj, summary, kind, matchKey: null, done: false, todos: [], skip: false, fromLlm: false });
    }
    return out;
  };
  const out = new Map();
  let raw = "";
  try { raw = await runJournalModel(prompt, autoLog.cfg, { automatic }); }
  catch (e) {
    autoLog._err = String(e.message || e);
    return fallback ? buildFallback() : out;
  }
  try {
    const arr = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
    for (const a of arr) {
      const item = items[Number(String(a.id).replace(/^s/, "")) - 1];
      const sid = item?.x.sid;
      if (!sid) continue;
      const meta = autoLog.usage.meta.get(sid) || {};
      const proj = autoLog.projectOf(item.x);
      const rules = autoLog.rules();
      const label = String(a.label || "").trim() ? J.formatProjectAutoTitle(a.label, proj, rules.titleMax, { wikiLink: rules.projectWikiLink }) : "";
      const kind = a.kind === "qa" ? "qa" : "code";
      const limit = kind === "qa" ? qaMax : codeMax;
      const given = String(a.summary || "").trim();
      const usable = [...given].length >= 4 && !/^(?:code|qa|json)$/i.test(given);
      const summary = (usable ? J.summaryText(given, limit) : "") || fallbackConclusion({ ask: item.x.text || meta.title || "", said: meta.lastText || "", kind, cfg: autoLog.cfg }).result;
      const m = Number.isInteger(a.match) && open[a.match - 1] ? open[a.match - 1] : null;
      out.set(sid, {
        label,
        proj,
        slug: J.normalizeTaskSlug(a.slug),
        kind,
        summary,
        matchKey: m ? J.workKey(m.label) : null,
        done: a.done === true,
        todos: (Array.isArray(a.todos) ? a.todos : []).map((t) => safeLabel(t, 50)).filter(Boolean).slice(0, 1),
        skip: !!a.skip || (!label && !m),
        fromLlm: true,
      });
    }
    autoLog._err = "";
  } catch {
    autoLog._err = t("模型回的不是 JSON");
    if (fallback) return buildFallback();
  }
  return out;
}
