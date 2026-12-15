// node test/record-icons.test.mjs —— AI 日志圆圈轮次 icon、Agent 桌面小图标与新旧格式兼容测试
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import path from "node:path";

test("record icons", async () => {
// Stub CodeMirror / Obsidian / PNG asset imports for headless Node testing.
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "@codemirror/view") {
    return {
      url: "data:text/javascript," + encodeURIComponent(\`
        export class WidgetType {}
        export const Decoration = {
          replace(spec) { return { kind: "replace", ...spec }; },
          mark(spec) { return { kind: "mark", ...spec }; },
          line(spec) { return { kind: "line", ...spec }; },
        };
        export const ViewPlugin = {
          fromClass(cls) { return { cls }; },
        };
      \`),
      shortCircuit: true,
    };
  }
  if (specifier === "@codemirror/state") {
    return {
      url: "data:text/javascript," + encodeURIComponent(\`
        export class RangeSetBuilder {
          constructor() { this.items = []; }
          add(from, to, value) { this.items.push({ from, to, value }); }
          finish() { return this.items; }
        }
      \`),
      shortCircuit: true,
    };
  }
  if (specifier === "@codemirror/language") {
    return {
      url: "data:text/javascript," + encodeURIComponent(\`
        export function syntaxTree() { return { resolveInner() { return null; } }; }
      \`),
      shortCircuit: true,
    };
  }
  if (/\\.png$/.test(specifier)) {
    return {
      url: "data:text/javascript," + encodeURIComponent("export default 'data:image/png;base64,iVBORw0KGgo=';"),
      shortCircuit: true,
    };
  }
  return next(specifier, context);
}
`));

const {
  matchRoundPrefix,
  matchRoundTextPrefix,
  matchBriefLabels,
  matchRobotMark,
  matchMemAnchor,
  matchContRef,
  agentFromClockLine,
  resolveLineAgent,
  recordIconsExtension,
  applyRecordIcons,
} = await import("../src/ui/record-views/record-icons.js");
const { syncSessionEntry } = await import("../src/journal.js");
const { isBriefRecord, parseAiRecordRow, aiRecordGroups, adBlockIdRanges } = await import("../src/ai-records.js");
const { recordCopyText } = await import("../src/ui/record-views/record-menu.js");

// 1. 圆圈轮次前缀匹配：新格式 + 历史 💬 格式，跳过 ❓ / 📋 / 累计总结
{
  const m1 = matchRoundPrefix("\t- 第1轮：**任务**：修日志；**结论**：已完成");
  assert.deepEqual(m1, { from: 3, to: 7, round: 1 });

  const m2 = matchRoundPrefix("  - 💬 第12轮：任务：旧格式；结论：仍渲染圆圈");
  assert.deepEqual(m2, { from: 4, to: 12, round: 12 });

  const m3 = matchRoundPrefix("- Round 3: Done");
  assert.deepEqual(m3, { from: 2, to: 11, round: 3 });

  assert.equal(matchRoundPrefix("  - ❓ 第2轮：用户提问不换圆圈"), null);
  assert.equal(matchRoundPrefix("  - 📋 第2轮：步骤 1/3"), null);
  assert.equal(matchRoundPrefix("  - 💬 累计总结：阶段性汇总"), null);
  assert.equal(matchRoundPrefix("  - 普通笔记：第2轮讨论"), null);

  assert.deepEqual(matchRoundTextPrefix("第4轮：**任务**：测试"), { from: 0, to: 4, round: 4 });
  assert.deepEqual(matchRoundTextPrefix("💬 第5轮：旧记录"), { from: 0, to: 7, round: 5 });
  assert.equal(matchRoundTextPrefix("❓ 第4轮：提问"), null);

  const legacyLine = "\t- 💬 第2轮：任务：旧任务；结论：旧结论";
  const lbls = matchBriefLabels(legacyLine);
  assert.equal(lbls.length, 2);
  assert.equal(legacyLine.slice(lbls[0].from, lbls[0].to), "任务");
  assert.equal(legacyLine.slice(lbls[1].from, lbls[1].to), "结论");
  assert.equal(matchBriefLabels("\t- 第1轮：**任务**：已加粗；**结论**：不重复").length, 0);
}

// 2. 任务行 🤖 定位
{
  const hit1 = matchRobotMark("- DOING 🤖 09:00-09:30 **agent-deck -> 优化日志** ^claude-abc1234567");
  assert.ok(hit1);
  assert.equal("- DOING 🤖 09:00-09:30 **agent-deck -> 优化日志** ^claude-abc1234567".slice(hit1.from, hit1.to), "🤖");

  const hit2 = matchRobotMark("\t- DONE 09:00 🤖 旧格式任务");
  assert.ok(hit2);
  assert.equal("\t- DONE 09:00 🤖 旧格式任务".slice(hit2.from, hit2.to), "🤖");

  const hitLower = matchRobotMark("- doing 🤖 09:00-09:30 任务");
  assert.ok(hitLower);
  assert.equal("- doing 🤖 09:00-09:30 任务".slice(hitLower.from, hitLower.to), "🤖");

  assert.equal(matchRobotMark("普通段落里聊到 🤖 图标"), null);
  assert.equal(matchRobotMark("- 普通手写项里提到 🤖 符号"), null);
}

// 2b. Dream ^mem-* 锚点识别：仅匹配行尾带前置空白（或行首）的 ^mem-* 块号
{
  const sampleMemLine = "\t- 第13轮：**任务**：x；**结论**：y ^mem-415481c8";
  const m = matchMemAnchor(sampleMemLine);
  assert.deepEqual(m, { from: sampleMemLine.indexOf(" ^mem-"), to: sampleMemLine.length, id: "^mem-415481c8" });
  assert.deepEqual(matchMemAnchor("^mem-solo123 "), { from: 0, to: 12, id: "^mem-solo123" });
  assert.equal(matchMemAnchor("- DOING 🤖 **任务** ^ad-123456"), null);
  assert.equal(matchMemAnchor("- 普通文本 ^mem-1234 后面还有正文"), null);
  assert.equal(matchMemAnchor("- 无空格粘连^mem-1234"), null);
}

// 3. Agent 归属推断：blockId → 🔗 → ⏱ → autoLogState → 空（保留 🤖）
{
  const byId = resolveLineAgent(["- DOING 🤖 09:00 **任务** ^agy-fix-1234567890"], 0);
  assert.equal(byId, "antigravity");

  const byLink = resolveLineAgent([
    "- DONE 🤖 09:00-09:20 **任务**",
    "\t- 🔗 [Codex：修构建](codex://threads/11111111-2222-3333-4444-555555555555)",
  ], 0);
  assert.equal(byLink, "codex");

  assert.equal(agentFromClockLine("\t- ⏱ 09:00–09:20 · 共 20m · 12k tok · Claude"), "claude");
  assert.equal(agentFromClockLine("\t- ⏱ 09:00–09:20 · 共 20m · DSH"), "dsh");

  const byClockAfterDoneClean = resolveLineAgent([
    "- DONE 🤖 09:00-09:20 **已清理块号的任务**",
    "\t- 第1轮：**任务**：修样式；**结论**：已修复",
    "\t- ⏱ 09:00–09:20 · 共 20m · 8k tok · Cursor",
  ], 0);
  assert.equal(byClockAfterDoneClean, "cursor");

  const byState = resolveLineAgent(["- DONE 🤖 09:00 **状态表里的任务**"], 0, {
    plugin: {
      settings: {
        autoLogState: {
          "2026-11-23": {
            "sid-1": { key: "🤖 **状态表里的任务**", agent: "opencode" },
          },
        },
      },
    },
  });
  assert.equal(byState, "opencode");

  const unknown = resolveLineAgent(["- DONE 🤖 09:00 **未知来源**"], 0);
  assert.equal(unknown, "");
}

// 4. 新格式写入与解析、复制兼容
{
  const out = syncSessionEntry("- DOING 🤖 10:00 **调整日志格式** ^claude-log-1234567890", {
    sid: "s-log",
    agent: "claude",
    blockId: "claude-log-1234567890",
    detail: "brief",
    granularity: "round",
    rounds: [{ n: 1, ask: "调整日志格式", said: "已完成调整。" }],
  }).text;
  const line = out.split("\n")[1];
  assert.ok(line.includes("- 第1轮：**任务**：调整日志格式；**结论**：已完成调整。"), line);
  assert.ok(!line.includes("💬"), line);
  assert.equal(isBriefRecord(line), true);
  const parsed = parseAiRecordRow(line);
  assert.equal(parsed.kind, "result");
  assert.equal(parsed.round, 1);
  assert.equal(parsed.task, "调整日志格式");
  assert.equal(parsed.conclusion, "已完成调整。");
  assert.equal(recordCopyText(line, "conclusion"), "已完成调整。");
  assert.equal(aiRecordGroups(out).length, 1);
}

// 5. CM6 装饰器：替换圆圈、Agent 桌面 icon 与 ^mem-* 徽标，光标落入区间时让位给源码
{
  const lines = [
    "- DOING 🤖 10:00 **任务** ^codex-fix-1234567890",
    "\t- 第1轮：**任务**：改样式；**结论**：已完成 ^mem-415481c8",
    "\t- 💬 第2轮：老格式结论",
    "\t- ❓ 第3轮：追问保持原样",
    "- DONE 🤖 11:00 **未知来源保留机器人**",
  ];
  const fullText = lines.join("\n");
  const offsets = [];
  let cursor = 0;
  for (const l of lines) {
    offsets.push({ from: cursor, to: cursor + l.length, text: l });
    cursor += l.length + 1;
  }
  const makeView = (selFrom, selTo) => ({
    state: {
      doc: {
        toString: () => fullText,
        lineAt(pos) {
          for (let i = 0; i < offsets.length; i++) {
            if (pos <= offsets[i].to) return { number: i + 1, ...offsets[i] };
          }
          const last = offsets.length - 1;
          return { number: last + 1, ...offsets[last] };
        },
      },
      selection: { ranges: [{ from: selFrom, to: selTo }] },
      field: () => null,
    },
    visibleRanges: [{ from: 0, to: fullText.length }],
  });

  const ext = recordIconsExtension({}, { codex: "data:image/png;base64,AAA" });
  const inst = new ext.cls(makeView(fullText.length, fullText.length));
  assert.equal(inst.decorations.length, 4, "replaces codex 🤖 + round 1 + ^mem-* + legacy round 2, skips ❓ and unknown 🤖");
  assert.equal(inst.decorations[0].value.widget.agent, "codex");
  assert.equal(inst.decorations[1].value.widget.round, 1);
  assert.equal(inst.decorations[2].value.widget.id, "^mem-415481c8");
  assert.equal(inst.decorations[3].value.widget.round, 2);
  for (let i = 1; i < inst.decorations.length; i++) {
    assert.ok(inst.decorations[i].from >= inst.decorations[i - 1].to, "decorations remain strictly ascending");
  }

  // 光标停在「第1轮：」内部时，该项退回源码
  const round1From = offsets[1].from + 3;
  const instEditing = new ext.cls(makeView(round1From, round1From));
  assert.equal(instEditing.decorations.length, 3, "selection touching round 1 reveals raw markdown");

  // 光标停在 ^mem-415481c8 内部时，块号退回源码
  const memPos = offsets[1].to - 3;
  const instEditingMem = new ext.cls(makeView(memPos, memPos));
  assert.equal(instEditingMem.decorations.length, 3, "selection touching ^mem-* reveals raw block id");

  // 圆圈徽章与记忆锚点徽章 DOM 结构
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    className: "",
    dataset: {},
    attrs: {},
    children: [],
    _text: "",
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text; },
    set textContent(v) { this._text = String(v); },
  });
  const fakeDoc = {
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
  };
  const RoundBadgeWidgetCls = inst.decorations[1].value.widget.constructor;
  const badgeEl = new RoundBadgeWidgetCls(9).toDOM({ dom: { ownerDocument: fakeDoc } });
  assert.equal(badgeEl.className, "ad-round-badge");
  assert.equal(badgeEl.dataset.round, "9");
  assert.equal(badgeEl.children.length, 1);
  assert.equal(badgeEl.children[0].className, "ad-round-badge__num");
  assert.equal(badgeEl.children[0].textContent, "9");
  assert.equal(badgeEl.textContent, "9");
  assert.equal(badgeEl.title, "第 9 轮");
  assert.equal(badgeEl.attrs["aria-label"], "第 9 轮");

  const MemAnchorWidgetCls = inst.decorations[2].value.widget.constructor;
  const memEl = new MemAnchorWidgetCls("^mem-415481c8").toDOM({ dom: { ownerDocument: fakeDoc } });
  assert.equal(memEl.className, "ad-mem-anchor");
  assert.equal(memEl.dataset.memId, "^mem-415481c8");
  assert.equal(memEl.children.length, 1);
  assert.equal(memEl.children[0].tagName, "SVG");
  assert.equal(memEl.children[0].attrs.class, "ad-mem-anchor__icon");
  assert.match(memEl.title, /\^mem-415481c8/);

  // 跨天续聊引用匹配、注释隐藏与徽标装饰（Live Preview + Reading View）
  const contLine = "- 📎 续聊 [[2026_12_01#^abc123|优化三件套并制作推广卡片]] · 00:01–01:24 · 第 9–20 轮 · Antigravity <!-- ad-cont:0ydq2rxvs1:8704c85e -->";
  const contHit = matchContRef(contLine);
  assert.ok(contHit);
  assert.equal(contLine.slice(contHit.prefixFrom, contHit.prefixTo), "📎 续聊 ");
  assert.equal(contLine.slice(contHit.metaFrom, contHit.metaTo), " · 00:01–01:24 · 第 9–20 轮 · Antigravity");
  assert.equal(contLine.slice(contHit.agentTailFrom, contHit.agentTailTo), " · Antigravity");
  assert.equal(contHit.agent, "antigravity");

  const enContLine = "- 📎 Continued [[2026_12_01#^abc123|Spiral polish]] · 00:01–01:24 · Claude <!-- ad-cont:abc:def1 -->";
  const enHit = matchContRef(enContLine);
  assert.ok(enHit);
  assert.equal(enHit.agent, "claude");

  const hiddenOnlyCont = adBlockIdRanges(contLine);
  assert.equal(hiddenOnlyCont.length, 1, "adBlockIdRanges hides trailing <!-- ad-cont:... --> even without ^ on line");
  assert.equal(contLine.slice(hiddenOnlyCont[0].from, hiddenOnlyCont[0].to), " <!-- ad-cont:0ydq2rxvs1:8704c85e -->");

  const contExt = recordIconsExtension({}, { antigravity: "data:image/png;base64,AAA" });
  const contView = {
    visibleRanges: [{ from: 0, to: contLine.length }],
    state: {
      doc: {
        lines: 1,
        lineAt() { return { from: 0, to: contLine.length, text: contLine, number: 1 }; },
        line() { return { from: 0, to: contLine.length, text: contLine, number: 1 }; },
      },
      selection: { ranges: [{ from: contLine.length, to: contLine.length }] },
    },
  };
  const contInst = new contExt.cls(contView);
  assert.equal(contInst.decorations[0].value.kind, "line");
  assert.equal(contInst.decorations[0].value.class, "ad-cont-line");
  assert.equal(contInst.decorations[1].value.kind, "replace");
  assert.equal(contInst.decorations[2].value.kind, "mark");
  assert.equal(contInst.decorations[2].value.class, "ad-cont-meta");
  assert.equal(contLine.slice(contInst.decorations[2].from, contInst.decorations[2].to), " · 00:01–01:24 · 第 9–20 轮");
  assert.equal(contInst.decorations[3].value.kind, "replace", "hides redundant trailing agent label when agent icon is shown");
  assert.equal(contLine.slice(contInst.decorations[3].from, contInst.decorations[3].to), " · Antigravity");

  const contCursorInTailView = {
    ...contView,
    state: {
      ...contView.state,
      selection: { ranges: [{ from: contHit.agentTailFrom + 3, to: contHit.agentTailFrom + 3 }] },
    },
  };
  const contCursorTailInst = new contExt.cls(contCursorInTailView);
  assert.equal(contCursorTailInst.decorations[3].value.kind, "mark", "reveals raw agent tail when cursor is inside it");
  assert.equal(contCursorTailInst.decorations[3].value.class, "ad-cont-meta");

  const contBadgeEl = contInst.decorations[1].value.widget.toDOM({ dom: { ownerDocument: fakeDoc } });
  assert.equal(contBadgeEl.className, "ad-cont-badge");
  assert.equal(contBadgeEl.children.some((c) => c.className === "ad-cont-badge__agent"), true);
  assert.equal(contBadgeEl.children.every((c) => !c.textContent), true, "ContBadgeWidget omits visible 续聊 text");
  assert.match(contBadgeEl.title, /跨天续聊.*Antigravity/);

  // Reading View post-processor on continuation ref <li>
  const makeNode = (tag, text = "") => {
    const node = {
      tagName: tag.toUpperCase(),
      nodeType: tag === "#text" ? 3 : 1,
      className: "",
      _cls: new Set(),
      dataset: {},
      attrs: {},
      children: [],
      childNodes: [],
      _text: text,
      classList: {
        add(...cs) { cs.forEach((c) => node._cls.add(c)); node.className = [...node._cls].join(" "); },
        contains(c) { return node._cls.has(c); },
      },
      appendChild(c) { this.children.push(c); this.childNodes.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      matches(sel) { return sel === "a.internal-link" && this.tagName === "A" && this._cls.has("internal-link"); },
      closest() { return null; },
      querySelector() { return null; },
      querySelectorAll(sel) { return sel === "li" && this.tagName === "UL" ? this.children : []; },
      replaceWith(rep) {
        if (!this.parent) return;
        const idx = this.parent.childNodes.indexOf(this);
        if (idx >= 0) this.parent.childNodes[idx] = rep;
      },
      get textContent() { return this.nodeType === 3 ? this._text : (this.childNodes.length ? this.childNodes.map((c) => c.textContent).join("") : this._text); },
      set textContent(v) { this._text = String(v); },
    };
    return node;
  };
  const ul2 = makeNode("ul");
  ul2.ownerDocument = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
  };
  const li2 = makeNode("li");
  li2.parent = ul2;
  const tLead = makeNode("#text", "📎 续聊 ");
  tLead.parent = li2;
  const aLink = makeNode("a", "设计番茄骰子插件方案");
  aLink.classList.add("internal-link");
  aLink.parent = li2;
  const tTail = makeNode("#text", " · 00:01–01:24 · Antigravity");
  tTail.parent = li2;
  li2.childNodes.push(tLead, aLink, tTail);
  ul2.children.push(li2);
  applyRecordIcons(ul2, { images: { antigravity: "data:image/png;base64,iVBORw0KGgo=" } });
  assert.ok(li2.classList.contains("ad-cont-item"));
  assert.equal(li2.childNodes[0].className, "ad-cont-badge");
  assert.equal(li2.childNodes[2].className, "ad-cont-meta");
  assert.equal(li2.childNodes[2].textContent, " · 00:01–01:24", "Reading View strips redundant trailing agent name when icon is shown");
}

{
  const rootDir = path.resolve(import.meta.dirname, "..");
  const recordCss = fs.readFileSync(path.join(rootDir, "src/styles/views/record-views.css"), "utf8");
  const editorCss = fs.readFileSync(path.join(rootDir, "src/styles/views/editor.css"), "utf8");
  const inlineCss = fs.readFileSync(path.join(rootDir, "src/styles/base/inline-note.css"), "utf8");
  const pillsCss = fs.readFileSync(path.join(rootDir, "src/styles/base/pills.css"), "utf8");
  for (const selector of [
    ".markdown-source-view.mod-cm6 .cm-line.ad-record-line,",
    ".markdown-source-view.mod-cm6 .cm-line.ad-cont-line,",
    ".ad-cont-meta {",
  ]) {
    const start = recordCss.indexOf(selector);
    assert.ok(start >= 0, `Expected CSS block for ${selector}`);
    const end = recordCss.indexOf("}", start);
    assert.equal(recordCss.slice(start, end).includes("font-size:"), false, `${selector} must not override body font-size`);
  }
  assert.equal(pillsCss.includes(".ad-cont-badge"), false, "borderless .ad-cont-badge must not use capsule tokens from pills.css");
  const contBadgeStart = inlineCss.indexOf(".ad-cont-badge {");
  assert.ok(contBadgeStart >= 0, "Expected .ad-cont-badge rule in base/inline-note.css");
  const contBadgeBlock = inlineCss.slice(contBadgeStart, inlineCss.indexOf("}", contBadgeStart));
  assert.equal(/\b(?:border|background)\s*:/.test(contBadgeBlock), false, ".ad-cont-badge is borderless and transparent");
  assert.equal(inlineCss.includes(".ad-agent-mark__img,\n.ad-cont-badge__agent"), true, "Agent and continuation icons share unified size/radius rules");
  assert.equal(recordCss.includes(".cm-underline") && recordCss.includes("text-decoration: none"), true, "continuation links clear CM6 default underline at rest");
  const progStart = editorCss.indexOf(".ad-prog {");
  assert.ok(progStart >= 0, "Expected .ad-prog rule in editor.css");
  const progBlock = editorCss.slice(progStart, editorCss.indexOf("\n  &", progStart));
  assert.equal(progBlock.includes("var(--font-text-size"), true, ".ad-prog should anchor size to --font-text-size rather than parent em");

  const tokStart = editorCss.indexOf(".ad-tok-dbs {");
  assert.ok(tokStart >= 0, "Expected .ad-tok-dbs rule in editor.css");
  const tokBlock = editorCss.slice(tokStart, editorCss.indexOf("\n  &:", tokStart));
  assert.equal(tokBlock.includes("var(--color-purple)"), false, ".ad-tok-dbs must not use purple");
  assert.equal(tokBlock.includes("var(--ad-board-accent"), true, ".ad-tok-dbs must use neutral slate --ad-board-accent");
  assert.equal(editorCss.includes(".ad-pill__reply") && editorCss.includes("var(--ad-board-accent"), true);
  assert.equal(recordCss.includes("color: var(--ad-board-accent") && recordCss.includes(".ad-mem-anchor") && recordCss.includes(".ad-record-line--pinned"), true);
}

console.log("PASS record-icons: round badge, agent desktop mark, bold task/conclusion and legacy compatibility");
});
