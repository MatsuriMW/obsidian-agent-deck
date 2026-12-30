// Agent Deck — 任务关键词的 Logseq 风格渲染：配色、tsq-ico 图标、完成/归档态文字。
//
// 这一层把 Logseq Style Tasks（TODOseq，同一位作者的另一支插件）的关键词视觉接了过来：
// 配色、图标路径、动画、类名（todoseq-keyword-formatted / tsq-ico / todoseq-completed-*）
// 与 --tsq-* 变量都是它的拷贝，样式表见 styles/views/keyword.css，两边看起来一致。
// 同时开着 TODOseq 并启用它的「格式化任务关键词」时这一层让位，避免同一行被装饰两次。
//
// AI 自动记录（行内带 🤖）不是待办：完成态不给关键词与正文加删除线。

import { Decoration, ViewPlugin, WidgetType } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { AUTO_MARK, DONE_KWS, TASK_KWS_RE_SRC } from "../../journal/index.js";
import { KIND, createKeywordIconEl } from "./keyword-icons.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");


// ---- 关键词识别 ----

const AI_MARK = AUTO_MARK.trim();
let compiled = null;

function keywordRegex() {
  if (!compiled) {
    const alternation = TASK_KWS_RE_SRC
      .split("|")
      .sort((a, b) => b.length - a.length)
      .map(escape)
      .join("|");
    compiled = new RegExp(
      `^(\\s*(?:>\\s*)*(?:(?:#{1,6}|[-*+]|\\d+[.)])\\s+)?(?:\\[[ xX/\\-]\\]\\s+)?(?:\\*\\*\\d{1,2}[:：]\\d{2}\\*\\*\\s*)?)(${alternation})(?=\\s|$)`,
      "u",
    );
  }
  return compiled;
}

/** 行首（列表标记、引用、复选框、**07:37** 时间之后）的关键词及其位置 */
export function keywordOf(text) {
  const m = keywordRegex().exec(String(text));
  return m ? { at: m[1].length, keyword: m[2].toUpperCase(), raw: m[2] } : null;
}

/** AI 自动记录（整行带 🤖）：完成也不划线 */
export const isAiRecordLine = (text) => String(text).includes(AI_MARK);

export const isDoneKeyword = (keyword) => DONE_KWS.includes(String(keyword || "").toUpperCase());

/**
 * TODOseq 在管关键词哪一层，这一层就让出去，避免同一行被装饰两次：
 * 「格式化任务关键词」管配色与完成态文字，「关键词图标」管 tsq-ico 图标。
 * 两个开关都关掉时，这一层整套接管。
 */
function todoSetting(plugin, key) {
  try {
    const plugins = resolveKernelContext(plugin).host.app?.plugins?.plugins || {};
    const todo = plugins["logseq-style-tasks"] || plugins["todoseq"];
    return todo?.settings ? todo.settings[key] : undefined;
  } catch {
    return undefined;
  }
}

export function todoSeqFormatsKeywords(plugin) {
  const value = todoSetting(plugin, "formatTaskKeywords");
  return value !== undefined && value !== false;
}

export function todoSeqRendersIcons(plugin) {
  const value = todoSetting(plugin, "keywordIcons");
  return value !== undefined && value !== false;
}

/** 配色与完成态文字这一层是否由这边渲染 */
const active = (plugin) =>
  resolveKernelContext(plugin).host.settings.keywordStyle !== false && !todoSeqFormatsKeywords(plugin);

/** 图标这一层是否由这边渲染 */
const activeIcons = (plugin) =>
  resolveKernelContext(plugin).host.settings.keywordStyle !== false && !todoSeqRendersIcons(plugin);

export const inCode = (view, pos) => {
  try {
    for (let n = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
      if (/codeblock|inline-code|frontmatter|hmd-code/i.test(n.name)) return true;
    }
  } catch {
    /* 没有语法树（很少见）就按正文处理 */
  }
  return false;
};

/** 关键词 → 图标种类；没有对应图标的关键词不上图标，其余照常上色 */
const kindOf = (keyword) => KIND[keyword] || null;
export { createKeywordIconEl };

class Icon extends WidgetType {
  constructor(keyword, kind, fire) {
    super();
    this.keyword = keyword;
    this.kind = kind;
    this.fire = fire;
  }

  eq(other) {
    return (
      other.keyword === this.keyword &&
      other.kind === this.kind &&
      other.fire === this.fire
    );
  }

  toDOM() {
    return createKeywordIconEl(this.keyword, document, { fire: this.fire }) || document.createElement("span");
  }

  ignoreEvent() {
    return false;
  }
}

// ---- 编辑器：关键词配色 + 完成态文字（AI 记录不划线） ----

const KEYWORD_CLASS = "todoseq-keyword-formatted ad-task-keyword";

export function keywordMarksExtension(plugin) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = this.build(view);
      }

      update(update) {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }

      build(view) {
        const out = new RangeSetBuilder();
        if (!active(plugin)) return out.finish();
        const doc = view.state.doc;
        // 行尾隐藏注释或块号会把同一行拆成多个可见范围。
        let next = 0;
        for (const { from, to } of view.visibleRanges) {
          let pos = Math.max(from, next);
          while (pos <= to) {
            const line = doc.lineAt(pos);
            const hit = keywordOf(line.text);
            if (hit && !inCode(view, line.from)) {
              const start = line.from + hit.at;
              const end = start + hit.raw.length;
              const done = isDoneKeyword(hit.keyword);
              const aiRecord = isAiRecordLine(line.text);
              const heading = /^\s*(?:>\s*)*#{1,6}\s+/.test(line.text);
              out.add(
                start,
                end,
                Decoration.mark({
                  class:
                    KEYWORD_CLASS +
                    (done && !aiRecord ? " todoseq-completed-keyword" : "") +
                    (heading ? " todoseq-heading-task-keyword" : ""),
                  attributes: { "data-task-keyword": hit.keyword },
                }),
              );
              if (done && !aiRecord && end < line.to) {
                out.add(
                  end,
                  line.to,
                  Decoration.mark({ class: "todoseq-completed-task-text" }),
                );
              }
            }
            pos = next = line.to + 1;
          }
        }
        return out.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

// ---- 编辑器：关键词图标（与 TODOseq 的 tsq-ico 相同，含切换关键词时播一次的动画） ----

const FIRE_MS = 2500;

export function keywordIconsExtension(plugin) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.fires = new Map();
        this.seq = 0;
        this.decorations = this.build(view);
      }

      /** 去掉关键词、时间和优先级后的正文：只改关键词时它不变 */
      bodyOf(text) {
        return text
          .replace(keywordRegex(), "$1")
          .replace(
            /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?/,
            "",
          )
          .replace(
            /^\s*(?:\[#[ABC]\]\s*)?(?:\d{1,2}[:：]\d{2}(?:\s*[-–~～]\s*\d{1,2}[:：]\d{2})?\s*)?(?:\[#[ABC]\]\s*)?/,
            "",
          )
          .trim();
      }

      update(update) {
        if (update.docChanged && activeIcons(plugin)) {
          const now = Date.now();
          const moved = new Map();
          for (const [pos, f] of this.fires) {
            if (now - f.at < FIRE_MS) moved.set(update.changes.mapPos(pos, 1), f);
          }
          this.fires = moved;
          const before = update.startState.doc;
          const after = update.state.doc;
          const fresh = [];
          let lines = 0;
          update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
            const was = new Map();
            for (
              let n = before.lineAt(fromA).number, end = before.lineAt(toA).number;
              n <= end && lines < 50;
              n++, lines++
            ) {
              const text = before.line(n).text;
              was.set(this.bodyOf(text), keywordOf(text)?.keyword || "");
            }
            for (
              let n = after.lineAt(fromB).number, end = after.lineAt(toB).number;
              n <= end && lines < 100;
              n++, lines++
            ) {
              const line = after.line(n);
              const hit = keywordOf(line.text);
              if (!hit) continue;
              const old = was.get(this.bodyOf(line.text));
              if (old !== undefined && old !== hit.keyword) fresh.push([line.from, hit.keyword]);
            }
          });
          if (fresh.length && fresh.length <= 5) {
            for (const [pos, keyword] of fresh) {
              this.fires.set(pos, { keyword, id: ++this.seq, at: now });
            }
          }
        }
        if (update.docChanged || update.viewportChanged || this.fires.size) {
          this.decorations = this.build(update.view);
        }
      }

      build(view) {
        const out = new RangeSetBuilder();
        if (!activeIcons(plugin)) return out.finish();
        const doc = view.state.doc;
        const now = Date.now();
        for (const [pos, f] of this.fires) {
          if (now - f.at >= FIRE_MS) this.fires.delete(pos);
        }
        // 一个内嵌块会把同一行拆成两段可见范围；从上一个扫完的下一行继续，别给一行放两个图标
        let next = 0;
        for (const { from, to } of view.visibleRanges) {
          for (let pos = Math.max(from, next); pos <= to; ) {
            const line = doc.lineAt(pos);
            const hit = keywordOf(line.text);
            const kind = hit && kindOf(hit.keyword);
            if (hit && kind && !inCode(view, line.from)) {
              const f = this.fires.get(line.from);
              const fire = f && f.keyword === hit.keyword ? f.id : 0;
              out.add(
                line.from + hit.at,
                line.from + hit.at,
                Decoration.widget({
                  widget: new Icon(hit.keyword, kind, fire),
                  side: -1,
                }),
              );
            }
            pos = next = line.to + 1;
          }
        }
        return out.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );
}

// ---- 阅读视图：关键词配色 + 完成态文字（TODOseq 在阅读视图也不放图标） ----

const BLOCK_CHILD_RE = /^(UL|OL|DIV|BLOCKQUOTE|PRE|TABLE|H[1-6])$/;

function firstTextChild(el) {
  for (const node of el.childNodes) {
    if (node.nodeType === 3 && node.textContent && node.textContent.trim()) return node;
  }
  return null;
}

function wrapRemainder(doc, keywordSpan) {
  const wrap = doc.createElement("span");
  wrap.className = "todoseq-completed-task-text";
  let cur = keywordSpan.nextSibling;
  while (cur) {
    const next = cur.nextSibling;
    if (cur.nodeType === 1 && BLOCK_CHILD_RE.test(cur.tagName)) break;
    wrap.append(cur);
    cur = next;
  }
  if (wrap.childNodes.length) keywordSpan.after(wrap);
}

// 便宜的第一道筛子：候选行必须以全大写或全小写关键词开头（`DOING …` / `todo …` / `> - TODO …`）。
// 命中才跑完整的关键词正则、再去查祖先与已渲染的标记，大笔记里省下大部分开销。
const LOOKS_LIKE_TASK = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?(?:\[[ xX/-]\]\s+)?(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?(?:todo4AI|[A-Z][A-Z0-9-]*|[a-z][a-z0-9-]*)\b/;
const TASK_HOSTS = "li, p, h1, h2, h3, h4, h5, h6";
const IN_CODE = "pre, code, .table-cell-wrapper";

export function applyKeywordStyle(root) {
  const host = root.querySelectorAll ? root : null;
  if (!host) return;
  for (const el of root.querySelectorAll(TASK_HOSTS)) {
    const node = firstTextChild(el);
    const text = node && node.textContent;
    if (!text || !LOOKS_LIKE_TASK.test(text)) continue;
    if (el.closest(IN_CODE)) continue;
    if (el.querySelector(".todoseq-keyword-formatted")) continue;
    const hit = keywordOf(text);
    if (!hit) continue;
    const before = text.slice(0, hit.at);
    const rest = text.slice(hit.at + hit.raw.length);
    const doc = el.ownerDocument;
    const kw = doc.createElement("span");
    const done = isDoneKeyword(hit.keyword);
    const heading = /^H[1-6]$/.test(el.tagName);
    const aiRecord = isAiRecordLine(el.textContent);
    kw.className =
      KEYWORD_CLASS +
      (done && !aiRecord ? " todoseq-completed-keyword" : "") +
      (heading ? " todoseq-heading-task-keyword" : "");
    kw.setAttribute("data-task-keyword", hit.keyword);
    kw.textContent = hit.raw;
    const frag = doc.createDocumentFragment();
    if (before) frag.append(before);
    frag.append(kw);
    node.replaceWith(frag);
    if (!rest) continue;
    const tail = doc.createTextNode(rest);
    kw.after(tail);
    if (done && !aiRecord) wrapRemainder(doc, kw);
  }
}

export function keywordPostProcessor(plugin) {
  return (el) => {
    if (!active(plugin)) return;
    applyKeywordStyle(el);
  };
}
