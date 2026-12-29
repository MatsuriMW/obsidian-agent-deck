import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { cleanupDelegatorDir, writeMockNodeBin } from "./helpers/mock-cli.mjs";
import { cleanUserPrompt, condenseUserPrompt, isPayloadWrapperPrompt } from "../src/core/prompt-text.js";
import * as J from "../src/journal/index.js";
import { aiRecordGroups, visibleTableEntries } from "../src/journal/ai-records.js";
import { buildProjectFolderTree } from "../src/projects/session-groups.js";
import { resolveProjectNote, resolveRegisteredProjectNote } from "../src/projects/folders.js";
import { DEFAULTS, deepMerge, AGENT_ORDER, journalPath, dayKeyToday } from "../src/constants.js";

const workRoot = path.resolve("/work").split(path.sep).join("/");

function makeDoc(src) {
  const arr = src.split("\n");
  const starts = [];
  let off = 0;
  for (const l of arr) { starts.push(off); off += l.length + 1; }
  return {
    length: src.length,
    lines: arr.length,
    toString: () => src,
    line(n) { const from = starts[n - 1]; return { number: n, from, to: from + arr[n - 1].length, length: arr[n - 1].length, text: arr[n - 1] }; },
    lineAt(pos) { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= pos) i++; return this.line(i + 1); },
  };
}

function makeVaultFixture(initialFiles = {}, { today = "" } = {}) {
  const settings = deepMerge(DEFAULTS, {
    journalFolder: "",
    journalFormat: "YYYY-MM-DD",
    autoLogDetail: "brief",
    autoLogGranularity: "round",
    autoLogMinMinutes: 0,
    roundPolish: false,
    autoLogMerge: false,
  });
  const resolvedToday = today || journalPath({}, settings);
  const files = new Map();
  for (const [p, text] of Object.entries(initialFiles)) {
    const basename = p.replace(/\.md$/i, "").split("/").pop();
    files.set(p, { path: p, basename, extension: p.endsWith(".md") ? "md" : "", text });
  }
  const reads = new Map();
  const resolveLink = (linkpath) => {
    const clean = String(linkpath || "").replace(/\\/g, "/").replace(/\.md$/i, "").trim();
    if (!clean) return null;
    for (const f of files.values()) {
      if (f.path === `${clean}.md` || f.path === clean || f.basename.toLowerCase() === clean.toLowerCase()) return f;
    }
    return null;
  };
  const plugin = {
    settings,
    jobs: {},
    vaultPath: "/tmp/ad-e2e-vault",
    usage: {
      meta: new Map(),
      files: new Map(),
      subs: new Map(),
      deskBySid: new Map(),
      sideChats: new Map(),
      isArchived: () => false,
      isSubagentSession: () => false,
      isSideQuestionSession: () => false,
      archivedSids: () => new Set(),
      summary: () => ({ list: [] }),
      liveSessions: () => [],
      subsOf: () => [],
    },
    app: {
      vault: {
        getAbstractFileByPath: (p) => files.get(p) || null,
        createFolder: async (p) => { if (!files.has(p)) files.set(p, { path: p, extension: "" }); },
        create: async (p, text) => {
          const basename = p.replace(/\.md$/i, "").split("/").pop();
          const f = { path: p, basename, extension: "md", text };
          files.set(p, f);
          return f;
        },
        read: async (f) => {
          reads.set(f.path, (reads.get(f.path) || 0) + 1);
          return f.text;
        },
        cachedRead: async (f) => f.text,
        process: async (f, fn) => { f.text = fn(f.text); },
      },
      workspace: {
        iterateAllLeaves: () => {},
        openLinkText: async () => {},
      },
      metadataCache: {
        getFirstLinkpathDest: (linkpath) => resolveLink(linkpath),
        getFileCache: (f) => {
          const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(f?.text || "");
          return m && /(?:^|\n)private:\s*true\b/i.test(m[1]) ? { frontmatter: { private: true } } : {};
        },
      },
    },
    readNote: async (p) => {
      reads.set(p, (reads.get(p) || 0) + 1);
      return files.get(p)?.text ?? "";
    },
    writeNote: async (p, text) => {
      const f = files.get(p);
      if (f) f.text = text;
    },
    ensureNoteFile: async (p, init = "") => {
      if (!files.has(p)) {
        const basename = p.replace(/\.md$/i, "").split("/").pop();
        files.set(p, { path: p, basename, extension: "md", text: init });
      }
      return { file: files.get(p), created: false };
    },
    saveJobs() {},
    saveSettings: async () => {},
    saveRuntimeState: async () => {},
    refreshUI() {},
    notice() {},
    agentEnabled: () => true,
    todayJournalPath: resolvedToday,
  };
  return { plugin, files, reads };
}

test("Flow 1: cleanUserPrompt strips Codex file-mention & payload headers and desktop round-1 uses clean job.question", async () => {
  const dirtyCodex = "Files mentioned by the user:\n## codex-clipboard-abc123.png\n\n更新首页愿景并同步 Wiki";
  assert.equal(cleanUserPrompt(dirtyCodex), "更新首页愿景并同步 Wiki");
  assert.equal(condenseUserPrompt(dirtyCodex), "更新首页愿景并同步 Wiki");

  const payloadZh = "本次任务的完整载荷（含上下文与来源）：`/tmp/payload.md`\n下面是被截断的摘要；两者冲突时以文件为准。\n\n实际核心任务";
  assert.equal(cleanUserPrompt(payloadZh), "实际核心任务");

  const payloadEn = "Full payload for this task (context and sources included): `/tmp/payload.md`\nThe summary below may be truncated; where they disagree, the file wins.\n\nActual task body";
  assert.equal(cleanUserPrompt(payloadEn), "Actual task body");

  const fenced = "```md\nFiles mentioned by the user: ## keep-inside-fence.png\n本次任务的完整载荷（含上下文与来源）：`keep.md`\n```\n真正任务";
  assert.ok(cleanUserPrompt(fenced).includes("## keep-inside-fence.png"), "code fence examples stay untouched");
  assert.ok(cleanUserPrompt(fenced).includes("本次任务的完整载荷"), "payload lead inside fence stays untouched");
  assert.equal(isPayloadWrapperPrompt("[上下文摘要]\nfoo"), true);
  assert.equal(isPayloadWrapperPrompt("真正的核心任务"), false);

  const { Delegator } = await loadPluginBundle("export * from './src/delegation/delegation.js';");
  const { plugin, files } = makeVaultFixture({
    "Projects/AgentDeck.md": "- DOING 🤖 更新首页 ^ad-home\n",
  });
  const sid = "11111111-2222-4333-8444-555555555501";
  const job = {
    id: "j-desk-1",
    agent: "codex",
    name: "更新首页",
    question: "- TODO 更新首页愿景并核对链接 ^ad-home",
    prompt: "本次任务的完整载荷（含上下文与来源）：`/tmp/p.md`\n下面是被截断的摘要；两者冲突时以文件为准。\n\n[上下文摘要]\n更新首页愿景",
    path: "Projects/AgentDeck.md",
    blockId: "ad-home",
    sessionId: sid,
    destination: "desktop",
    state: "done",
    result: "已完成首页愿景更新并通过构建校验。",
    conversation: [
      { role: "user", text: "本次任务的完整载荷（含上下文与来源）：`/tmp/p.md`\n下面是被截断的摘要；两者冲突时以文件为准。\n\n[上下文摘要]" },
      { role: "assistant", text: "已完成首页愿景更新并通过构建校验。" },
    ],
  };
  plugin.jobs[job.id] = job;
  const delegator = new Delegator(plugin);
  await delegator.writeResult(job);

  const note = files.get("Projects/AgentDeck.md").text;
  assert.ok(note.includes("更新首页愿景并核对链接"), "round 1 task uses clean job.question");
  assert.ok(!note.includes("本次任务的完整载荷"), "payload wrapper header never leaks into round 1");
});

test("Flow 2: multi-line background records & settled Q&A fold cleanly in outline Live Preview and Reading View", async () => {
  const cmStub = `export class WidgetType{}; export const Decoration={set:r=>r,replace:spec=>({range:(from,to)=>({from,to,spec})}),line:spec=>({range:from=>({from,to:from,spec})}),widget:spec=>({range:from=>({from,to:from,spec})})}, EditorView={}, EditorState={transactionFilter:{of:f=>f}}, StateEffect={define:()=>{const t={of:value=>({type:t,value,is:x=>x===t})};return t}}, StateField={define:c=>c}, ViewPlugin={fromClass:c=>c}, foldedRanges=s=>({between:()=>{}}), foldEffect={of:v=>({value:v,is:()=>false})}, unfoldEffect={of:v=>({value:v,is:()=>false})};`;
  const { aiRecordDisplayExtension, setRecordsOpenEffect, renderAIRecords } = await loadPluginBundle(
    "export * from './src/ui/record-views/record-display.js';",
    { cmStub },
  );
  const { Delegator } = await loadPluginBundle("export * from './src/delegation/delegation.js';");

  // <= 500 chars multi-line background result stays verbatim in Markdown
  const { plugin: bgP, files } = makeVaultFixture({
    "Projects/Demo.md": "- DOING 后台脚本 ^ad-bg1\n",
  });
  const bgReply = "步骤说明：\n\n1. 拉取配置\n2. 校验结果\n\n```sh\necho ok\n```";
  const bgJob = {
    id: "j-bg-1",
    agent: "claude",
    name: "后台脚本",
    blockId: "ad-bg1",
    path: "Projects/Demo.md",
    sessionId: "bg-sess-1",
    destination: "background",
    state: "done",
    result: bgReply,
    conversation: [
      { role: "user", text: "写一个校验脚本" },
      { role: "assistant", text: bgReply },
    ],
  };
  bgP.jobs[bgJob.id] = bgJob;
  await new Delegator(bgP).writeResult(bgJob);
  const md = files.get("Projects/Demo.md").text;
  assert.ok(md.includes("1. 拉取配置") && md.includes("echo ok"), "<= 500 char background reply stays verbatim in note");

  // Outline Live Preview folds multi-line continuation lines when collapsed, reveals all when open
  const doc = makeDoc(md);
  const uiPlugin = {
    settings: { aiRecordDisplay: "latest1", aiRecordDefaultView: "outline", aiRecordViews: {}, aiRecordExpanded: {}, aiRecordClosed: {} },
    agentShortNames: { claude: "Claude" },
    saveSettings() {},
    refreshUI() {},
  };
  const [field] = aiRecordDisplayExtension(uiPlugin, {});
  const collapsed = field.create({ doc });
  const roundLineIdx = md.split("\n").findIndex((l) => /第1轮：/.test(l));
  const lastLineIdx = md.trimEnd().split("\n").length - 1;
  assert.ok(roundLineIdx > 0 && lastLineIdx > roundLineIdx);
  const hiddenStart = doc.line(roundLineIdx + 2).from;
  const hiddenEnd = doc.line(lastLineIdx + 1).to;
  assert.ok(
    collapsed.decorations.some((d) => d.spec.inclusive === false && d.from <= hiddenStart && d.to >= hiddenEnd),
    "multi-line continuation lines are hidden in collapsed outline mode",
  );
  assert.ok(
    collapsed.decorations.some((d) => d.spec.class && String(d.spec.class).includes("ad-record-brief-clamped")),
    "multi-line header line receives brief clamp class when collapsed",
  );
  const expanded = field.update(collapsed, {
    docChanged: false,
    state: { doc },
    effects: [setRecordsOpenEffect.of({ keys: ["ad-bg1"], open: true })],
  });
  assert.ok(
    !expanded.decorations.some((d) => d.spec.inclusive === false),
    "expanding reveals all multi-line continuation lines",
  );

  // Reading View marks multi-line <li> with ad-record-multiline-clamped when collapsed
  uiPlugin.settings.aiRecordExpanded = {};
  uiPlugin.settings.aiRecordClosed = {};
  const mkEl = (tag, rvDoc) => ({
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    ownerDocument: rvDoc,
    parentNode: null,
    parentElement: null,
    childNodes: [],
    children: [],
    id: "",
    dataset: {},
    attrs: {},
    classList: {
      _set: new Set(),
      add(...cs) { cs.forEach((c) => this._set.add(c)); },
      remove(...cs) { cs.forEach((c) => this._set.delete(c)); },
      toggle(c, f) { if (f === undefined ? !this._set.has(c) : f) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    },
    appendChild(c) { c.parentNode = this; c.parentElement = this; this.childNodes.push(c); if (c.nodeName !== "#text") this.children.push(c); return c; },
    insertBefore(c, ref) { c.parentNode = this; c.parentElement = this; const idx = this.childNodes.indexOf(ref); if (idx >= 0) this.childNodes.splice(idx, 0, c); else this.childNodes.push(c); if (c.nodeName !== "#text") this.children.push(c); return c; },
    remove() { if (this.parentNode) { this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this); this.parentNode.children = this.parentNode.children.filter((x) => x !== this); } },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener() {},
    closest(sel) { return sel === "li" && this.nodeName === "LI" ? this : this.parentElement?.closest?.(sel) || null; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const parts = sel.split(",").map((s) => s.trim());
      const out = [];
      const matchOne = (node, p) => {
        if (p === ":scope > p") return node.parentElement === this && node.nodeName === "P";
        if (p === "li ul, li ol") return (node.nodeName === "UL" || node.nodeName === "OL") && node.parentElement?.nodeName === "LI";
        if (p === "ul, ol") return node.nodeName === "UL" || node.nodeName === "OL";
        if (p === "span:nth-child(2)") return node.nodeName === "SPAN" && this.children.filter((c) => c.nodeName === "SPAN")[1] === node;
        return parts.includes(node.nodeName.toLowerCase());
      };
      const walk = (node) => { for (const c of node.children) { if (matchOne(c, sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    get textContent() { return this.childNodes.map((c) => c.textContent).join(""); },
    set textContent(v) { this.childNodes = [{ nodeName: "#text", nodeType: 3, textContent: String(v ?? ""), parentNode: this }]; this.children = []; },
  });
  const rvDoc = { createElement: (t) => mkEl(t, rvDoc), createTextNode: (txt) => ({ nodeName: "#text", nodeType: 3, textContent: String(txt ?? "") }), createTreeWalker: () => ({ nextNode: () => null }) };
  const rootUl = mkEl("ul", rvDoc);
  const parentLi = mkEl("li", rvDoc); parentLi.dataset.line = "0";
  const parentP = mkEl("p", rvDoc); parentP.textContent = "DOING 后台脚本 ^ad-bg1";
  parentLi.appendChild(parentP);
  const childUl = mkEl("ul", rvDoc);
  const roundLi = mkEl("li", rvDoc); roundLi.dataset.line = String(roundLineIdx);
  const p1 = mkEl("p", rvDoc); p1.textContent = "第1轮：步骤说明：";
  const pre = mkEl("pre", rvDoc); pre.textContent = "echo ok";
  roundLi.appendChild(p1); roundLi.appendChild(pre);
  childUl.appendChild(roundLi); parentLi.appendChild(childUl); rootUl.appendChild(parentLi);
  const cleanupRv = renderAIRecords(rootUl, uiPlugin, { getSectionInfo: () => ({ lineStart: 0, lineEnd: lastLineIdx, text: md }), sourcePath: "Projects/Demo.md" });
  assert.equal(roundLi.classList.contains("ad-record-multiline-clamped"), true, "Reading View clamps multi-line background <li>");
  parentP.children.find((c) => c.className === "ad-records-toggle").onclick();
  assert.equal(roundLi.classList.contains("ad-record-multiline-clamped"), false, "Reading View un-clamps when expanded");
  cleanupRv();

  // Settled ❓/✍️ folds, while pending ❓ and unsent ✍️ stay outside records
  const qaNote = [
    "- DOING 任务 ^ad-qa",
    "\t- ❓ 第1轮：用哪个分支？ ^ad-q-1111",
    "\t- ✍️ 答：main ^ad-a-1111",
    "\t- 第2轮：**任务**：切分支；**结论**：已切到 main <!-- ad-turn:s1:2 -->",
    "\t- ❓ 第2轮：要打 tag 吗？ ^ad-q-2222",
    "\t- ✍️ 答：要",
  ].join("\n");
  const qaGroup = aiRecordGroups(qaNote)[0];
  assert.ok(qaGroup.records.includes(1) && qaGroup.records.includes(2), "settled Q&A lines enter records for folding");
  assert.ok(!qaGroup.records.includes(4) && !qaGroup.records.includes(5), "pending Q and unsent A never get hidden");
  assert.deepEqual(visibleTableEntries(qaGroup, qaNote.split("\n"), "latest1", false).map((e) => e.line), [3]);

  // Reading View also keeps pending Q visible outside record folding
  const qaUl = mkEl("ul", rvDoc);
  const qaParent = mkEl("li", rvDoc); qaParent.dataset.line = "0";
  const qaParentP = mkEl("p", rvDoc); qaParentP.textContent = "DOING 任务 ^ad-qa";
  qaParent.appendChild(qaParentP);
  const qaChildUl = mkEl("ul", rvDoc);
  const mkQaLi = (lineIdx, txt) => {
    const li = mkEl("li", rvDoc); li.dataset.line = String(lineIdx);
    const p = mkEl("p", rvDoc); p.textContent = txt;
    li.appendChild(p); qaChildUl.appendChild(li); return li;
  };
  const qSettledLi = mkQaLi(1, "❓ 第1轮：用哪个分支？");
  const aSettledLi = mkQaLi(2, "✍️ 答：main");
  mkQaLi(3, "第2轮：任务：切分支；结论：已切到 main");
  const qPendingLi = mkQaLi(4, "❓ 第2轮：要打 tag 吗？");
  const aUnsentLi = mkQaLi(5, "✍️ 答：要");
  qaParent.appendChild(qaChildUl); qaUl.appendChild(qaParent);
  const cleanupQaRv = renderAIRecords(qaUl, uiPlugin, { getSectionInfo: () => ({ lineStart: 0, lineEnd: 5, text: qaNote }), sourcePath: "Projects/Demo.md" });
  assert.equal(qSettledLi.classList.contains("ad-record-hidden"), true, "Reading View folds settled Q");
  assert.equal(aSettledLi.classList.contains("ad-record-hidden"), true, "Reading View folds settled A");
  assert.equal(qPendingLi.classList.contains("ad-record-item"), false, "Reading View never absorbs pending Q");
  assert.equal(aUnsentLi.classList.contains("ad-record-item"), false, "Reading View never absorbs unsent A");
  cleanupQaRv();
});

test("Flow 3: closed project note syncs external Codex rounds & skips unchanged reads; background external follow-up avoids 1200-char truncation", async () => {
  const { JournalSync } = await loadPluginBundle("export * from './src/journal/sync.js';");
  const { Delegator } = await loadPluginBundle("export * from './src/delegation/delegation.js';");
  const codexSid = "22222222-3333-4444-8555-666666666601";
  const bgSid = "33333333-4444-5555-8666-777777777702";
  const { plugin, files, reads } = makeVaultFixture({
    "Projects/CodexProj.md": [
      "# CodexProj",
      "",
      "- DOING 🤖 联调同步 ^ad-cproj",
      `\t- 🔗 [Codex：联调同步](codex://threads/${codexSid})`,
      "\t- 第1轮：**任务**：首轮；**结论**：已启动 <!-- ad-turn:22222222:1 -->",
    ].join("\n"),
    "Projects/BgProj.md": [
      "# BgProj",
      "",
      "- DOING 🤖 后台长回答 ^ad-bgproj",
      `\t- 🔗 [Claude](claude://resume?session=${bgSid})`,
      "\t- 第1轮：首轮完成 <!-- ad-turn:33333333:1 -->",
    ].join("\n"),
  });

  // Closed project note (openViews empty) receives external round 2 & 3 from Codex
  plugin.usage.meta.set(codexSid, {
    agent: "codex",
    state: "wait",
    lastAt: Date.now(),
    rounds: [
      { n: 1, ask: "首轮", said: "已启动", at: Date.now() - 3000 },
      { n: 2, ask: "补充第二轮", said: "已在 Codex 桌面补齐第二轮修复", at: Date.now() - 2000 },
      { n: 3, ask: "补充第三轮", said: "已在 Codex 桌面跑通回归测试", at: Date.now() - 1000 },
    ],
  });
  plugin.jobs.c1 = { id: "c1", agent: "codex", sessionId: codexSid, path: "Projects/CodexProj.md", blockId: "ad-cproj", name: "联调同步", state: "done", linkWritten: true };

  const sync = new JournalSync(plugin);
  await sync.run({ force: true });
  const afterSync1 = files.get("Projects/CodexProj.md").text;
  assert.ok(afterSync1.includes("已在 Codex 桌面补齐第二轮修复"), "closed project note synced round 2");
  assert.ok(afterSync1.includes("已在 Codex 桌面跑通回归测试"), "closed project note synced round 3");

  // Unchanged meta skips disk read on non-force run
  const readsBefore = reads.get("Projects/CodexProj.md") || 0;
  sync._at = 0;
  await sync.run({ force: false });
  assert.equal(reads.get("Projects/CodexProj.md") || 0, readsBefore, "_closedNoteSig avoids re-reading unchanged closed notes");

  // External round 4 triggers re-sync
  plugin.usage.meta.get(codexSid).rounds.push({ n: 4, ask: "第四轮", said: "第四轮也已写回", at: Date.now() });
  sync._at = 0;
  await sync.run({ force: false });
  assert.ok(files.get("Projects/CodexProj.md").text.includes("第四轮也已写回"), "new external round invalidates _closedNoteSig and syncs");

  // Background job external follow-up > 1200 chars recovers full untruncated text via disk conversation file
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-bg-disk-"));
  try {
    const jsonl = path.join(dir, "bg-sess.jsonl");
    const longR2 = "完整后台外部追问正文。".repeat(160) + "TAIL_UNTRUNCATED_END";
    fs.writeFileSync(jsonl, [
      JSON.stringify({ type: "user", message: { content: "第一轮" } }),
      JSON.stringify({ type: "assistant", message: { content: "首轮完成" } }),
      JSON.stringify({ type: "user", message: { content: "外部追问第二轮完整问题" } }),
      JSON.stringify({ type: "assistant", message: { content: longR2 } }),
    ].join("\n"), "utf8");
    plugin.usage.files.set(jsonl, { path: jsonl, agent: "claude", sid: bgSid });
    plugin.usage.meta.set(bgSid, {
      agent: "claude",
      state: "wait",
      file: jsonl,
      rounds: [
        { n: 1, ask: "第一轮", said: "首轮完成" },
        { n: 2, ask: "外部追问第二轮完整问题", said: longR2.slice(0, 1200) },
      ],
    });
    const bgJob = {
      id: "bg1",
      agent: "claude",
      sessionId: bgSid,
      path: "Projects/BgProj.md",
      blockId: "ad-bgproj",
      name: "后台长回答",
      destination: "background",
      state: "done",
      linkWritten: true,
      conversation: [
        { role: "user", text: "第一轮" },
        { role: "assistant", text: "首轮完成" },
      ],
    };
    plugin.jobs.bg1 = bgJob;
    const delegator = new Delegator(plugin);
    plugin.delegator = delegator;
    await sync.run({ force: true });
    await new Promise((r) => setTimeout(r, 30));
    const answerFile = files.get(bgJob.backgroundFiles[2].path);
    assert.ok(answerFile?.text.includes("TAIL_UNTRUNCATED_END"), "disk readConversation recovers full >1200 char external round");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Flow 4: noteDispatchJournal bug fix + bidirectional Project <-> Journal mirrors & DONE keepIds", async () => {
  const { AutoLog } = await loadPluginBundle("export * from './src/journal/autolog.js';");
  const { Delegator } = await loadPluginBundle("export * from './src/delegation/delegation.js';");
  const { markBound } = await loadPluginBundle("export * from './src/notes/delegation.js';");
  const { resolveMirrorLine, updateMirrorBlock } = await loadPluginBundle("export * from './src/notes/sessions.js';");
  const { planJournal, renderJournal } = await loadPluginBundle("export * from './src/journal/organize.js';");

  // 4A. Default noteDispatchMirror=true mirrors non-journal job into existing today's journal, resolves & survives organizeJournal + DONE
  const baseSettings = deepMerge(DEFAULTS, { journalFolder: "", journalFormat: "YYYY-MM-DD" });
  const day = dayKeyToday(baseSettings);
  const today = journalPath({}, baseSettings, day);
  const todayTarget = today.replace(/\.md$/i, "");
  const initialJournal = [
    "<!-- agent-deck:layout:start -->",
    "",
    "---",
    "<!-- agent-deck:section:active:heading -->",
    "## 正在做",
    "<!-- agent-deck:section:active:end -->",
    "",
    "---",
    "<!-- agent-deck:section:todo:heading -->",
    "## 还要做",
    "<!-- agent-deck:section:todo:end -->",
    "",
    "---",
    "<!-- agent-deck:section:done:heading -->",
    "## 已完成",
    "<!-- agent-deck:section:done:end -->",
    "",
    "---",
    "<!-- agent-deck:layout:end -->",
  ].join("\n");
  const { plugin, files } = makeVaultFixture({
    [today]: initialJournal,
    "Projects/Demo.md": "- TODO 梳理项目架构\n",
    "Projects/Secret.md": "---\nprivate: true\n---\n# Secret\n",
  }, { today });
  plugin.settings.projectFolders = { Demo: `${workRoot}/Demo`, Secret: `${workRoot}/Secret` };
  plugin.markBound = (sid, bid, key, extra) => markBound(plugin, sid, bid, key, extra);
  const delegator = new Delegator(plugin);
  const sid1 = "44444444-5555-4666-8777-888888888801";
  const job1 = {
    id: "j-mir-1",
    agent: "codex",
    name: "梳理项目架构",
    path: "Projects/Demo.md",
    lineText: "- TODO 梳理项目架构",
    noteDispatch: true,
    destination: "desktop",
  };
  await delegator.writeLink(job1, sid1);
  assert.ok(job1.blockId, "project task received blockId");
  assert.equal(job1.mirrored, true, "job flagged as mirrored");
  const jText1 = files.get(today).text;
  const expectedMirror = `- ![[Projects/Demo#^${job1.blockId}]]`;
  assert.ok(jText1.includes(expectedMirror), "today's journal received exact mirror line");

  // Idempotent on repeat call
  await delegator.writeLink(job1, sid1);
  assert.equal(files.get(today).text.split(expectedMirror).length - 1, 1, "mirror insertion is idempotent");

  // Nautilus Spiral bridge resolveMirrorLine + updateMirrorBlock works on the mirror
  const resolved = await resolveMirrorLine(plugin, expectedMirror, today);
  assert.equal(resolved?.path, "Projects/Demo.md");
  assert.equal(resolved?.blockId, job1.blockId);
  const upd = await updateMirrorBlock(plugin, { path: resolved.path, blockId: resolved.blockId }, (line) => line.replace("DELEGATED", "DONE"));
  assert.equal(upd.changed, true);

  // Survives organizeJournal
  const organized = renderJournal(planJournal(files.get(today).text));
  assert.ok(organized.includes(expectedMirror), "mirror survives organizeJournal inside active section");

  // 4B. noteDispatchJournal=true unblocks both desktop & background note dispatches into AutoLog
  const ndSid = "55555555-6666-4777-8888-999999999902";
  plugin.settings.noteDispatchJournal = true;
  plugin.settings.noteDispatchSessions[ndSid] = Date.now();
  plugin.jobs.ndBg = { id: "ndBg", agent: "claude", sessionId: ndSid, destination: "background", state: "done" };
  plugin.markBound(ndSid, "ad-ndbg", "项目后台任务", { noteDispatch: true });
  plugin.usage.meta.set(ndSid, { agent: "claude", state: "wait", cwd: `${workRoot}/Demo`, lastText: "已完成后台检查。", rounds: [{ n: 1, ask: "检查", said: "已完成后台检查。" }] });

  // 4C. External session in registered Demo project + private Secret project
  assert.equal(DEFAULTS.projectNoteAutoLink, false, "projectNoteAutoLink defaults to false to keep top-level project notes clean");
  plugin.settings.projectNoteAutoLink = true;
  const extSid = "66666666-7777-4888-8999-aaaaaaaaaa03";
  const secSid = "77777777-8888-4999-8aaa-bbbbbbbbbb04";
  plugin.usage.meta.set(extSid, { agent: "codex", state: "wait", cwd: `${workRoot}/Demo`, title: "外部开发任务", lastText: "修好外部接口。", rounds: [{ n: 1, ask: "修接口", said: "修好外部接口。" }] });
  plugin.usage.meta.set(secSid, { agent: "codex", state: "wait", cwd: `${workRoot}/Secret`, title: "私密任务", lastText: "完成。", rounds: [{ n: 1, ask: "私密", said: "完成。" }] });
  const dayMeta = day;
  plugin.usage.summary = () => ({
    list: [
      { sid: ndSid, agent: "claude", min: 5, segs: [[60, 65]], cwd: `${workRoot}/Demo`, title: "项目后台任务", text: "项目后台任务", out: 100, fresh: 200 },
      { sid: extSid, agent: "codex", min: 8, segs: [[70, 78]], cwd: `${workRoot}/Demo`, title: "外部开发任务", text: "外部开发任务", out: 120, fresh: 240 },
      { sid: secSid, agent: "codex", min: 6, segs: [[80, 86]], cwd: `${workRoot}/Secret`, title: "私密任务", text: "私密任务", out: 80, fresh: 160 },
    ],
  });
  const autoLog = new AutoLog(plugin);
  autoLog.dayKey = () => dayMeta;
  autoLog.nowMin = () => 100;
  await autoLog.run({ fallback: true, manual: true, notify: false });

  const todayAfter = files.get(today).text;
  assert.ok(todayAfter.includes("项目后台任务") || todayAfter.includes(ndSid.slice(0, 8)), "noteDispatchJournal=true lets background note dispatch enter daily journal");
  assert.ok(files.get("Projects/Demo.md").text.includes("## AI 会话"), "external session mirrored to Demo project note");
  const extRec = plugin.settings.autoLogState[dayMeta][extSid];
  assert.ok(extRec?.blockId, "external session got blockId");
  assert.ok(files.get("Projects/Demo.md").text.includes(`- ![[${todayTarget}#^${extRec.blockId}]]`), "project note contains exact journal mirror");
  assert.ok(!files.get("Projects/Secret.md").text.includes("![["), "private: true project note is never modified");

  // Archiving external session to DONE keeps mirrored journal ^blockId intact
  plugin.usage.isArchived = (id) => id === extSid;
  plugin.usage.archivedSids = () => new Set([extSid]);
  await autoLog.run({ fallback: true, manual: true, notify: false });
  assert.equal(files.get(today).text.includes(`^${extRec.blockId}`), true, "DONE cleanup preserves mirrored journal ^blockId");

  // Shared resolveProjectNote / resolveRegisteredProjectNote guards private, excludedDirs & registeredOnly
  assert.equal(resolveRegisteredProjectNote(plugin.app, plugin.settings, { cwd: `${workRoot}/Demo` })?.path, "Projects/Demo.md");
  assert.equal(resolveRegisteredProjectNote(plugin.app, plugin.settings, { cwd: `${workRoot}/Secret` }), null, "private: true note blocked");
  const { plugin: exclP } = makeVaultFixture({ "Private/Alpha.md": "# Alpha", "Projects/Unreg.md": "# Unreg" });
  exclP.settings.delegate = { ...exclP.settings.delegate, excludedDirs: ["Private"] };
  assert.equal(resolveProjectNote(exclP.app, exclP.settings, { project: "Alpha" }), null, "excludedDirs blocked");
  assert.equal(resolveRegisteredProjectNote(exclP.app, exclP.settings, { project: "Unreg" }), null, "registeredOnly skips unregistered project");
  assert.equal(resolveProjectNote(exclP.app, exclP.settings, { project: "Unreg" })?.path, "Projects/Unreg.md");
});

test("Flow 5: inline Reply on unanswered ❓, FollowUp on finished background & pills, and Dispatch Round N on board wave", async () => {
  const { buildDecorations } = await loadPluginBundle("export { buildDecorations } from './src/ui/editor/editor.js';");
  const { renderBoardWaveBanner } = await loadPluginBundle("export * from './src/ui/fractal-board/fractal-board-dom.js';");

  const lines = [
    "- DOING DSH 待答问 ^ad-qtask",
    "\t- 🔗 [DeepSeek Harness：待答](dsh://open) `session-11111111-2222-3333-4444-555555555511`",
    "\t- ❓ 第1轮：先跑单测吗？ ^ad-q-open1",
    "- DOING DSH 已答历史 ^ad-qhist",
    "\t- 🔗 [DeepSeek Harness：历史](dsh://open) `session-11111111-2222-3333-4444-555555555512`",
    "\t- ❓ 第1轮：历史问题？ ^ad-q-hist1",
    "\t- 第1轮：已完成 <!-- ad-turn:s-hist:1 -->",
    "- DOING Claude 后台完成 ^ad-bgdone",
    "\t- 🔗 [Claude：后台](claude://resume?session=11111111-2222-3333-4444-555555555513)",
    "\t- 第1轮：已完成 <!-- ad-turn:s-bg:1 -->",
    "- DOING Codex 桌面结束 ^ad-cdone",
    "\t- 🔗 [Codex：桌面](codex://threads/11111111-2222-3333-4444-555555555514)",
    "- DOING Codex 未指定模型 ^ad-cbound",
    "\t- 🔗 [Codex：桌面](codex://threads/11111111-2222-3333-4444-555555555515)",
  ];
  const src = lines.join("\n");
  const doc = makeDoc(src);
  const view = {
    state: {
      doc,
      selection: { main: { empty: true, head: doc.line(8).from } }, // cursor on background done parent line (index 7)
      field: () => ({ file: { path: "Projects/Demo.md" } }),
    },
    visibleRanges: [{ from: 0, to: src.length }],
  };
  class CaptureBuilder {
    constructor() { this.items = []; }
    add(from, to, val) { this.items.push({ from, to, val }); }
    finish() { return this.items; }
  }
  const FakeDeco = { widget: (s) => ({ type: "widget", ...s }), line: (s) => ({ type: "line", ...s }) };
  const plugin = {
    settings: { showEditorPills: true, dragGrip: true },
    _lastEditor: view,
    editorInfoField: "ei",
    jobs: {
      bg: { id: "bg", agent: "claude", sessionId: "11111111-2222-3333-4444-555555555513", path: "Projects/Demo.md", blockId: "ad-bgdone", destination: "background", state: "done", name: "后台" },
      cd: { id: "cd", agent: "codex", sessionId: "11111111-2222-3333-4444-555555555514", path: "Projects/Demo.md", blockId: "ad-cdone", destination: "desktop", transport: "app-server", state: "done", name: "桌面" },
    },
    lineMap: () => ({
      lines,
      sessionByParent: new Map([
        [0, { sid: "session-11111111-2222-3333-4444-555555555511", agent: "dsh", state: "wait" }],
        [7, { sid: "11111111-2222-3333-4444-555555555513", agent: "claude", state: "wait" }],
        [10, { sid: "11111111-2222-3333-4444-555555555514", agent: "codex", state: "wait" }],
        [12, { sid: "11111111-2222-3333-4444-555555555515", agent: "codex", state: "idle", model: "" }],
      ]),
    }),
    jobAtLine: (_p, n) => (n === 7 ? plugin.jobs.bg : n === 10 ? plugin.jobs.cd : null),
    nautilusOwnsLine: () => false,
    sessionsAtTask: (_p, line) => (line === 0 ? [{ sid: "session-11111111-2222-3333-4444-555555555511", agent: "dsh" }] : []),
    canContinueSession: () => true,
    defaultTarget: () => "claude",
    modelLabel: () => "",
    sessionProgressText: () => "",
    pillTitle: () => "",
  };
  const items = buildDecorations(view, plugin, { BuilderClass: CaptureBuilder, DecorationClass: FakeDeco });
  const qWidgets = items.filter((it) => it.val?.widget?.constructor?.name === "ReplyQuestionWidget");
  assert.deepEqual(qWidgets.map((w) => w.val.widget.line), [2], "ReplyQuestionWidget renders only on unanswered pending ❓, not historical answered ❓");

  const followWidgets = items.filter((it) => it.val?.widget?.constructor?.name === "FollowUpWidget");
  assert.deepEqual(followWidgets.map((w) => w.val.widget.line), [7], "FollowUpWidget renders on finished background task line at cursor");
  assert.equal(items.filter((it) => it.val?.widget?.constructor?.name === "GripWidget").length, 0, "GripWidget suppressed when FollowUpWidget renders");

  // PillWidget on done desktop Codex line exposes inline 继续追问 button
  const pill10 = items.find((it) => it.val?.widget?.constructor?.name === "PillWidget" && it.val.widget.line === 10);
  assert.ok(pill10);
  const mkSpanDoc = () => {
    const mk = (tag) => ({
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      dataset: {},
      style: { setProperty() {} },
      attrs: {},
      listeners: {},
      children: [],
      classList: { _s: new Set(), add(...cs) { cs.forEach((c) => this._s.add(c)); }, contains(c) { return this._s.has(c); } },
      appendChild(c) { this.children.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      closest() { return null; },
    });
    return { createElement: mk, createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ""), children: [] }) };
  };
  const prevDoc = globalThis.document;
  globalThis.document = mkSpanDoc();
  try {
    const pillDom = pill10.val.widget.toDOM();
    const findCls = (n, cls) => (String(n.className || "").split(/\s+/).includes(cls) ? [n] : []).concat(...(n.children || []).map((c) => findCls(c, cls)));
    const replyBtns = findCls(pillDom, "ad-pill__reply");
    assert.equal(replyBtns.length, 1, "done continuable PillWidget includes inline 继续追问 button");
    assert.equal(replyBtns[0].textContent, "继续追问");
    const boundPill = items.find((it) => it.val?.widget?.constructor?.name === "PillWidget" && it.val.widget.line === 12);
    assert.ok(boundPill);
    assert.equal(findCls(boundPill.val.widget.toDOM(), "ad-pill__meta")[0].textContent, "Codex");
  } finally {
    globalThis.document = prevDoc;
  }

  // Board wave banner renders "派发第 2 轮 (2)" and triggers dispatchBoardGroup
  const dispatched = [];
  const docDom = {
    createElement: (tag) => {
      const node = {
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        type: "",
        attrs: {},
        listeners: {},
        children: [],
        appendChild(c) { this.children.push(c); return c; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      };
      return node;
    },
  };
  const wrap = docDom.createElement("div");
  renderBoardWaveBanner(docDom, wrap, {
    widget: {
      plugin: {
        jobs: {},
        dispatchBoardGroup: (p, l) => dispatched.push({ p, l }),
      },
      activeGroup: { line: 4 },
      bannerWave: { id: "w1", path: "Projects/Demo.md", state: "done", round: 1, totalStages: 1, nextTaskCount: 2, summary: "第一轮完成", workers: [{ title: "w1", state: "done" }], steward: { enabled: true, agent: "claude" } },
    },
    readySortedAgents: () => ({ ordered: ["claude"], labelOf: (x) => x }),
  });
  const btns = [];
  const walkBtns = (n) => { if (n.tagName === "BUTTON") btns.push(n); for (const c of n.children || []) walkBtns(c); };
  walkBtns(wrap);
  const nextRoundBtn = btns.find((b) => b.textContent === "派发第 2 轮 (2)");
  assert.ok(nextRoundBtn, "done wave banner with nextTaskCount renders 派发第 2 轮 button");
  nextRoundBtn.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(dispatched, [{ p: "Projects/Demo.md", l: 4 }]);
});

test("Flow 6: Codex-Desktop-style project folder tree & AgentDeckView projects mode", async () => {
  const now = Date.now();
  const tree = buildProjectFolderTree(
    [{ sid: "s-live", agent: "codex", state: "run", cwd: `${workRoot}/Alpha`, lastAt: now, title: "Live Alpha" }],
    [
      { sid: "s-live", agent: "codex", state: "wait", cwd: `${workRoot}/Alpha`, lastAt: now - 500, title: "Old Alpha" },
      { sid: "s-beta", agent: "claude", state: "wait", cwd: `${workRoot}/Beta`, lastAt: now - 1000, title: "Single Beta" },
    ],
    {
      projectFolders: { Alpha: `${workRoot}/Alpha`, EmptyProj: `${workRoot}/EmptyProj` },
      now,
      defaultLimit: 8,
    },
  );
  assert.equal(tree.length, 3);
  assert.equal(tree[0].name, "Alpha");
  assert.equal(tree[0].sessions.length, 1, "live + recent deduplicated by agent:sid");
  assert.equal(tree[0].sessions[0].state, "run", "live state overrides recent");
  assert.equal(tree[1].name, "Beta");
  assert.equal(tree[1].sessions.length, 1, "1-session project preserved as folder");
  assert.equal(tree[2].name, "EmptyProj");
  assert.equal(tree[2].sessions.length, 0, "0-session registered folder still listed");

  class MiniNode {
    constructor(tag = "div") {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.classes = new Set();
      this.dataset = {};
      this.attrs = {};
      this.style = { setProperty() {} };
      this._text = "";
    }
    get textContent() { return this._text || this.children.map((c) => c.textContent).join(""); }
    set textContent(v) { this._text = String(v ?? ""); this.children = []; }
    get className() { return [...this.classes].join(" "); }
    set className(v) { this.classes = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
    addClass(...cs) { cs.forEach((c) => this.classes.add(c)); }
    removeClass(...cs) { cs.forEach((c) => this.classes.delete(c)); }
    toggleClass(c, f) { if (f) this.classes.add(c); else this.classes.delete(c); }
    hasClass(c) { return this.classes.has(c); }
    createDiv(o = {}) { return this.createEl("div", o); }
    createSpan(o = {}) { return this.createEl("span", o); }
    createEl(tag, o = {}) {
      const n = new MiniNode(tag);
      if (o.cls) n.className = o.cls;
      if (o.text !== undefined) n.textContent = o.text;
      if (o.attr) for (const [k, v] of Object.entries(o.attr)) n.attrs[k] = String(v);
      this.appendChild(n);
      return n;
    }
    appendChild(n) { return this.insertBefore(n, null); }
    insertBefore(n, ref) {
      if (n === ref) return n;
      n.remove();
      n.parentNode = this;
      const i = this.children.indexOf(ref);
      this.children.splice(i < 0 ? this.children.length : i, 0, n);
      return n;
    }
    removeChild(n) { n.remove(); }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
      this.parentNode = null;
    }
    focus() {}
    get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] || null; }
    get firstChild() { return this.children[0] || null; }
    getBoundingClientRect() { return { top: 0, height: 100 }; }
    empty() { this.children = []; this._text = ""; }
    addEventListener() {}
    setAttribute(k, v) { this.attrs[k] = String(v); }
    querySelectorAll(sel) {
      const cls = sel.startsWith(".") ? sel.slice(1) : "";
      const out = [];
      const walk = (n) => { for (const c of n.children || []) { if (cls ? c.classes.has(cls) : c.tagName === sel.toUpperCase()) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const addedFolder = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sidebar-project-"));
  globalThis.document = { activeElement: null };
  globalThis.projectPageUI = { MiniNode };
  try {
    const { AgentDeckView, mountJournalSortControls } = await loadPluginBundle(
      "export * from './src/ui/sidebar/view.js'; export { mountJournalSortControls } from './src/ui/editor/journal-sort-controls.js';", {
      pngLoader: "dataurl",
      obsidianStub: `
        export class ItemView { constructor(leaf) { Object.assign(this, leaf); } registerEvent() {} }
        export class Menu {
          items = [];
          addItem(build) {
            const item = {
              setTitle(title) { this.title = title; return this; },
              setIcon() { return this; },
              onClick(run) { this.run = run; return this; },
              setSubmenu() { return this.submenu = new Menu(); },
            };
            build(item);
            this.items.push(item);
          }
          showAtMouseEvent() { globalThis.projectPageUI.menu = this; }
        }
        export class Modal {
          constructor(app) { this.app = app; this.contentEl = new globalThis.projectPageUI.MiniNode(); }
          open() { globalThis.projectPageUI.modal = this; this.onOpen?.(); }
          close() { this.onClose?.(); }
        }
        export class FuzzySuggestModal extends Modal { setPlaceholder() {} }
      `,
      extraStubs: {
        "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};",
        "src/core/lattice.js": "export function lattice(){};",
        "src/ui/editor/editor.js": 'export const SESSION_MIME="test";',
      },
    });
    const preferred = { basename: "Alpha brief", path: "Projects/Alpha brief.md", extension: "md" };
    const other = { basename: "Aardvark", path: "Aardvark.md", extension: "md" };
    const opened = [];
    let saved;
    const plugin = {
      views: new Set(),
      settings: {
        projectFolders: { Alpha: `${workRoot}/Alpha`, EmptyProj: `${workRoot}/EmptyProj` },
        ui: { sidebarMode: "overview", recentDays: 7, agentCards: { order: [...AGENT_ORDER], hidden: [], pinned: [] } },
      },
      jobs: {},
      usage: { subsOf: () => [] },
      store: { get: () => null, range: () => [] },
      app: {
        vault: {
          getMarkdownFiles: () => [other, preferred],
          getAbstractFileByPath: (filePath) => [other, preferred].find((file) => file.path === filePath),
        },
        workspace: { openLinkText: (filePath) => opened.push(filePath) },
        metadataCache: { getFirstLinkpathDest: () => preferred },
      },
      agentEnabled: () => true,
      isPrimary: () => false,
      liveSessions: () => [{ sid: "s-live", agent: "codex", state: "run", cwd: `${workRoot}/Alpha`, lastAt: now, title: "Live Alpha" }],
      recentSessions: () => [{ sid: "s-beta", agent: "claude", state: "error", cwd: `${workRoot}/Beta`, lastAt: now - 86400000, title: "Old error in Beta" }],
      saveSettings: () => { saved = JSON.stringify(plugin.settings); },
      acceptsItemDrag: () => false,
      openSession: () => {},
      openConversation: () => {},
      openProjectFolder: () => {},
      openProjectWorkbench: () => {},
    };
    const contentEl = new MiniNode("div");
    const makeView = (el) => {
      const v = new AgentDeckView({ containerEl: { isShown: () => true }, contentEl: el }, plugin);
      v.sparkline = () => {};
      return v;
    };
    const view = makeView(contentEl);
    view.render();
    const modeBtns = contentEl.querySelectorAll(".ad-modebar__btn");
    assert.equal(modeBtns.length, 2, "sidebar top mode bar renders 总览 & 项目");
    modeBtns[1].onclick();
    assert.equal(plugin.settings.ui.sidebarMode, "projects");
    const folders = contentEl.querySelectorAll(".ad-projfolder");
    assert.equal(folders.length, 3, "projects mode renders all 3 folder cards including 0-session & 1-session");
    assert.equal(folders[0].dataset.project, "Alpha", "old project errors do not outrank recent project activity");
    assert.equal(folders[2].querySelector(".ad-projfolder__empty").textContent, "最近 7 天还没有会话");
    const order = () => contentEl.querySelectorAll(".ad-projfolder").map((card) => card.dataset.project);
    const findCard = (name) => contentEl.querySelectorAll(".ad-projfolder").find((card) => card.dataset.project === name);
    const button = (parent, label) => parent.querySelectorAll("button").find((btn) => btn.attrs["aria-label"] === label);
    const click = { stopPropagation() {} };
    const menu = (project) => {
      button(findCard(project), "更多项目操作").onclick(click);
      return globalThis.projectPageUI.menu.items;
    };
    const choose = (project, label) => menu(project).find((item) => item.title === label).run();

    const drag = { ...click, clientY: 0, preventDefault() {}, dataTransfer: { setData() {} } };
    findCard("Beta").querySelector(".ad-projfolder__grip").ondragstart(drag);
    findCard("Alpha").ondragover(drag);
    assert.ok(findCard("Alpha").hasClass("is-drop-before"));
    findCard("Alpha").ondrop(drag);
    assert.deepEqual(order(), ["Beta", "Alpha", "EmptyProj"]);
    choose("Beta", "恢复最近活动排序");
    assert.deepEqual(order(), ["Alpha", "Beta", "EmptyProj"]);

    menu("Beta").find((item) => item.title === "设置优先级").submenu.items
      .find((item) => item.title === "优先级 A").run();
    assert.deepEqual(order(), ["Beta", "Alpha", "EmptyProj"]);
    choose("Alpha", "置顶项目");
    assert.deepEqual(order(), ["Alpha", "Beta", "EmptyProj"]);

    button(findCard("Alpha"), "绑定项目笔记").onclick(click);
    assert.deepEqual(opened, [], "no inferred note opens before the user picks");
    const picker = globalThis.projectPageUI.modal;
    assert.equal(picker.getItems()[0], preferred, "a similar name is offered above unrelated notes");
    picker.onChooseItem(preferred);
    const noteButton = button(findCard("Alpha"), "打开项目笔记");
    noteButton.onclick(click);
    assert.deepEqual(opened, [preferred.path, preferred.path]);

    choose("Alpha", "编辑项目规则");
    const remarkModal = globalThis.projectPageUI.modal.contentEl;
    const remarkInputs = remarkModal.querySelectorAll("textarea");
    remarkInputs[2].value = "上线前复核";
    remarkInputs[2].oninput?.();
    remarkModal.querySelectorAll("button").find((btn) => btn.textContent === "保存").onclick();
    assert.equal(findCard("Alpha").querySelector(".ad-projfolder__remark").textContent, "上线前复核");
    assert.ok(menu("Alpha").some((item) => item.title === "编辑项目规则"));
    assert.ok(menu("Alpha").some((item) => item.title === "更换绑定笔记"));
    assert.ok(!menu("Alpha").some((item) => item.title === "打开项目任务看板"));
    assert.ok(!menu("Alpha").some((item) => item.title === "上移" || item.title === "下移"));

    button(contentEl, "添加项目文件夹").onclick();
    const addModal = globalThis.projectPageUI.modal.contentEl;
    addModal.querySelector("input").value = addedFolder;
    addModal.querySelectorAll("button").find((btn) => btn.textContent === "添加").onclick();
    assert.ok(findCard(path.basename(addedFolder)));
    assert.deepEqual(plugin.settings.projectFolders, { Alpha: `${workRoot}/Alpha`, EmptyProj: `${workRoot}/EmptyProj`, [path.basename(addedFolder)]: addedFolder.replace(/\\/g, "/") });
    assert.equal(JSON.parse(saved).ui.sidebarProjects.version, 3);

    plugin.settings = JSON.parse(saved);
    const reopened = new MiniNode();
    makeView(reopened).render();
    const rows = reopened.querySelectorAll(".ad-projfolder");
    assert.equal(rows[0].dataset.project, "Alpha");
    assert.equal(rows[1].querySelector(".ad-projfolder__priority").textContent, "A");
    assert.equal(rows[0].querySelector(".ad-projfolder__remark").textContent, "上线前复核");
    assert.ok(button(rows[0], "打开项目笔记"));

    choose("Beta", "从项目页移除");
    choose(path.basename(addedFolder), "从项目页移除");
    assert.deepEqual(order(), ["Alpha", "EmptyProj"]);
    assert.ok(fs.statSync(addedFolder).isDirectory(), "removing a project leaves its local directory intact");
    plugin.settings = JSON.parse(saved);
    const afterRemoval = new MiniNode();
    makeView(afterRemoval).render();
    assert.deepEqual(afterRemoval.querySelectorAll(".ad-projfolder").map((card) => card.dataset.project), ["Alpha", "EmptyProj"]);

    const restore = button(contentEl, "恢复已移除的项目");
    restore.onclick(click);
    globalThis.projectPageUI.menu.items.find((item) => item.title === "Beta").run();
    restore.onclick(click);
    globalThis.projectPageUI.menu.items.find((item) => item.title === path.basename(addedFolder)).run();
    assert.ok(restore.hasClass("is-hidden"));
    assert.ok(findCard("Beta"));
    assert.ok(findCard(path.basename(addedFolder)));

    const historical = fs.mkdtempSync(path.join(os.tmpdir(), "ad-journal-project-"));
    try {
      plugin.views.add(view);
      const day = "2025-02-10";
      plugin.store.days = { [day]: { list: [{ cwd: historical }] } };
      const host = new MiniNode();
      const cleanup = mountJournalSortControls(host, plugin, { path: journalPath(plugin.app, plugin.settings, day) });
      const toggle = host.querySelector(".ad-journal-sort__pending-toggle");
      assert.ok(toggle, "unregistered project chips are folded behind a single toggle by default");
      assert.ok(!host.querySelectorAll("button").some(btn => btn.textContent.startsWith("+ ")), "chips stay hidden until expanded");
      toggle.onclick();
      const suggestion = () => host.querySelectorAll("button").find(btn => btn.textContent.startsWith("+ "));
      suggestion().onclick();
      const modal = globalThis.projectPageUI.modal.contentEl;
      assert.equal(modal.querySelector("input").value, historical.replace(/\\/g, "/"));
      modal.querySelectorAll("button").find(btn => btn.textContent === "添加").onclick();
      assert.ok(!suggestion());
      assert.ok(findCard(path.basename(historical)), "the open sidebar displays the added folder immediately");
      cleanup();
    } finally {
      fs.rmSync(historical, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(addedFolder, { recursive: true, force: true });
    delete globalThis.projectPageUI;
    delete globalThis.document;
  }
});

test("Flow 7: Magpie/native-default model mode clears stale job.model on continueSession while preserving explicit model", { timeout: 15000 }, async () => {
  const { Delegator } = await loadPluginBundle("export * from './src/delegation/delegation.js';");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-magpie-cont-"));
  let delegator;
  try {
    const eventsPath = path.join(dir, "codex-events.jsonl");
    const mockCodex = writeMockNodeBin(dir, "codex", `
const fs = require('fs'), rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(eventsPath)}, line + '\\n');
  if (m.id == null) return;
  let result = {};
  if (m.method === 'thread/resume') result = { thread: { id: m.params.threadId }, model: m.params.model || 'gpt-6.2-sol' };
  if (m.method === 'turn/start') result = { turn: { id: 'turn-1' } };
  process.stdout.write(JSON.stringify({ id: m.id, result }) + '\\n');
  if (m.method === 'turn/start') {
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ method: 'item/completed', params: { threadId: m.params.threadId, item: { type: 'agentMessage', text: 'MAGPIE_CONT_OK' } } }) + '\\n');
      process.stdout.write(JSON.stringify({ method: 'turn/completed', params: { threadId: m.params.threadId, turn: { id: 'turn-1', status: 'completed' } } }) + '\\n');
    }, 15);
  }
});
`);
    const { plugin } = makeVaultFixture({ "Projects/Demo.md": "- DOING ^ad-m1\n" });
    plugin.vaultPath = dir;
    plugin.settings.delegate.codex = { transport: "desktop", model: "", effort: "low", cwd: dir, path: mockCodex, sandbox: "workspace-write", project: false };
    const sid = "88888888-1111-4222-8333-444444444401";
    plugin.jobs.m1 = {
      id: "m1",
      agent: "codex",
      name: "Magpie 单项目续聊",
      sessionId: sid,
      path: "Projects/Demo.md",
      blockId: "ad-m1",
      cwd: dir,
      model: "gpt-6.1-sol",
      effort: "low",
      destination: "background",
      state: "done",
    };
    delegator = new Delegator(plugin);
    await delegator.continueSession({ sid, agent: "codex", cwd: dir }, "第二轮按 Magpie 默认模型继续");
    await delegator.runners.get("m1").closed;
    assert.equal(plugin.jobs.m1.state, "done");

    const evs1 = fs.readFileSync(eventsPath, "utf8").trim().split("\n").map(JSON.parse);
    const resume1 = evs1.filter((x) => x.method === "thread/resume").pop();
    const turn1 = evs1.filter((x) => x.method === "turn/start").pop();
    assert.equal("model" in resume1.params, false, "delegate.codex.model='' omits stale job.model on thread/resume");
    assert.equal("model" in turn1.params, false, "delegate.codex.model='' omits stale job.model on turn/start");

    // Explicit configured model still propagates to follow-up rounds
    plugin.settings.delegate.codex.model = "gpt-6.1-sol";
    plugin.jobs.m1.state = "done";
    await delegator.continueSession({ sid, agent: "codex", cwd: dir }, "第三轮显式指定模型");
    await delegator.runners.get("m1").closed;
    assert.equal(plugin.jobs.m1.state, "done");
    const evs2 = fs.readFileSync(eventsPath, "utf8").trim().split("\n").map(JSON.parse);
    const resume2 = evs2.filter((x) => x.method === "thread/resume").pop();
    assert.equal(resume2.params.model, "gpt-6.1-sol", "explicit default model still forwards job.model on resume");
  } finally {
    cleanupDelegatorDir(delegator, dir);
  }
});

test("Flow 8: opt-in projectNoteAutoLink mirrors journal-dispatched jobs idempotently, keeps cross-day anchors, and handles bound sync", async () => {
  const { ensureProjectNoteMirrorForJob } = await loadPluginBundle("export * from './src/delegation/writeback.js';");
  const { AutoLog } = await loadPluginBundle("export * from './src/journal/autolog.js';");
  const sid = "99999999-1111-4222-8333-444444444401";
  const day = dayKeyToday(DEFAULTS);
  const journalFile = `${day}.md`;
  const { plugin, files } = makeVaultFixture({
    "Projects/Alpha.md": "# Alpha\n\n## AI 会话\n\n",
    [journalFile]: `- DOING 🤖 [[Alpha]] 执行核心测试 ^ad-j1\n\t- 🔗 [Codex](codex://threads/${sid})\n`,
  }, { today: journalFile });
  plugin.settings.projectFolders = { Alpha: `${workRoot}/Alpha` };
  plugin.settings.projectNoteAutoLink = true;
  plugin.usage.meta.set(sid, { agent: "codex", state: "done", cwd: `${workRoot}/Alpha`, lastAt: Date.now() });
  const job = {
    id: "job-1", agent: "codex", sessionId: sid, path: journalFile,
    blockId: "ad-j1", cwd: `${workRoot}/Alpha`, project: "Alpha", state: "done",
  };
  plugin.jobs["job-1"] = job;

  const mirrored1 = await ensureProjectNoteMirrorForJob({ plugin, settings: plugin.settings, saveJobs() {} }, job);
  assert.equal(mirrored1, true);
  assert.equal(job.mirrored, true);
  const journalTarget = journalFile.replace(/\.md$/, "");
  assert.ok(files.get("Projects/Alpha.md").text.includes(`![[${journalTarget}#^ad-j1]]`));

  // Repeat call & syncProjectNoteMirrors are idempotent (never duplicate mirror line)
  const textAfterFirst = files.get("Projects/Alpha.md").text;
  const autolog = new AutoLog(plugin);
  const keepIds = autolog.crossDayKeepIds(day);
  assert.equal(keepIds.has("ad-j1"), true, "mirrored journal job keeps its blockId across days");
  const added = await autolog.syncProjectNoteMirrors(day, files.get(journalFile));
  assert.equal(added, 0, "existing mirror is not duplicated on sync");
  assert.equal(files.get("Projects/Alpha.md").text, textAfterFirst);

  // Sync also works when autoLogState marks a bound journal job (skip: true, bound: true, !noteDispatch)
  const sid2 = "99999999-1111-4222-8333-444444444402";
  files.get(journalFile).text += `- DOING 🤖 [[Alpha]] 另一条任务 ^ad-j2\n\t- 🔗 [Codex](codex://threads/${sid2})\n`;
  plugin.usage.meta.set(sid2, { agent: "codex", state: "wait", cwd: `${workRoot}/Alpha`, lastAt: Date.now() });
  plugin.jobs["job-2"] = { id: "job-2", agent: "codex", sessionId: sid2, path: journalFile, blockId: "ad-j2", cwd: `${workRoot}/Alpha`, state: "waiting" };
  plugin.settings.autoLogState = { [day]: { [sid2]: { blockId: "ad-j2", bound: true, skip: true } } };
  const added2 = await autolog.syncProjectNoteMirrors(day, files.get(journalFile));
  assert.equal(added2, 1, "bound non-noteDispatch job mirrors into project note");
  assert.ok(files.get("Projects/Alpha.md").text.includes(`![[${journalTarget}#^ad-j2]]`));
});

test("Cross-day continuation and historical archive keep project mirror targets", async () => {
  const { AutoLog } = await loadPluginBundle("export * from './src/journal/autolog.js';");
  const today = "2026_12_11", prior = "2026_12_10";
  const resumed = "11111111-2222-4333-8444-555555555501";
  const archived = "11111111-2222-4333-8444-555555555502";
  const resumedId = J.makeBlockId(resumed, "codex");
  const archivedId = J.makeBlockId(archived, "codex");
  const completedId = "ad-completed-task";
  const { plugin, files } = makeVaultFixture({
    "Journal/2026-12-11.md": `- DONE 🤖 **已归档的项目任务** ^${completedId}\n`,
    "Journal/2026-12-10.md": `- DOING 🤖 **跨日续聊** ^${resumedId}\n- DOING 🤖 **上个日记的项目任务** ^${archivedId}\n`,
    "Projects/Alpha.md": `- ![[Journal/2026-12-11#^${completedId}]]\n- ![[Journal/2026-12-10#^${archivedId}]]\n`,
  }, { today: "Journal/2026-12-11.md" });
  plugin.settings.journalFolder = "Journal";
  const archivedRow = { sid: archived, agent: "codex", segs: [[50, 60]], out: 0, fresh: 0 };
  plugin.usage.summary = (day) => ({ list: day === prior ? [archivedRow] : [] });
  plugin.usage.meta.set(archived, { agent: "codex", archived: true, lastAt: Date.now() });
  plugin.settings.autoLogState = {
    [today]: { completed: { blockId: completedId, projectMirrored: "Projects/Alpha.md", status: "done" } },
    [prior]: {
      [resumed]: { key: "跨日续聊", blockId: resumedId, status: "doing" },
      [archived]: { key: "上个日记的项目任务", label: "上个日记的项目任务", blockId: archivedId, agent: "codex", status: "doing", projectMirrored: "Projects/Alpha.md" },
    },
  };
  const autolog = new AutoLog(plugin);

  const todayFile = autolog.journalFile(today), priorFile = autolog.journalFile(prior);
  assert.ok(todayFile && priorFile);
  await autolog.syncCrossDayRefs(today, todayFile, new Map([[prior, [{ sid: resumed, agent: "codex", segs: [[15, 19]] }]]]));
  const todayText = todayFile.text;
  assert.ok(todayText.includes(`#^${resumedId}`));
  assert.ok(todayText.includes(`^${completedId}`), "cross-day writes preserve completed mirror targets");

  await autolog.archivePast(new Set([archived]), today);
  assert.ok(priorFile.text.split("\n").some((line) => line.startsWith("- DONE ") && line.endsWith(`^${archivedId}`)), "archive clock updates preserve past mirror targets");
});
