// Consolidated test suite: conclusion-layer.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from conclusion-layer.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');



const {
  CONCLUSION_STYLES,
  DEFAULT_CUSTOM_CONCLUSION_PROMPT,
  resolveConclusionConfig,
  prepareReplyForSummary,
  prepareTaskForSummary,
  conclusionGuidanceForAutoLog,
  buildTurnConclusionPrompt,
  buildMergeConclusionPrompt,
  parseConclusionResponse,
  fallbackConclusion,
  summarizeTurn,
  summarizeMerge,
  previewConclusion,
} = await import("../src/journal/conclusion.js");

test("resolveConclusionConfig normalizes style, bounds, and custom fields", () => {
  const def = resolveConclusionConfig({});
  assert.equal(def.style, "balanced");
  assert.equal(def.codeMax, 90);
  assert.equal(def.qaMax, 200);
  assert.equal(def.mergeMax, 180);

  const custom = resolveConclusionConfig({
    conclusionStyle: "structured",
    conclusionMaxCode: 10,
    conclusionMaxQA: 999,
    conclusionMaxMerge: 20,
    summaryPrompt: "  先写状态  ",
    conclusionPromptTemplate: "  {{reply}}  ",
  });
  assert.equal(custom.style, "structured");
  assert.equal(custom.codeMax, 20);
  assert.equal(custom.qaMax, 800);
  assert.equal(custom.mergeMax, 60);
  assert.equal(custom.extraPrompt, "先写状态");
  assert.equal(custom.customTemplate, "{{reply}}");

  assert.equal(resolveConclusionConfig({ conclusionStyle: "unknown" }).style, "balanced");
});

test("prepareReplyForSummary folds long code blocks and large tables while preserving short snippets and head/tail", () => {
  const bigCode = "```js\n" + "const a = 1;\n".repeat(30) + "```";
  const shortErr = "```text\nERR_FAIL: line 12\n```";
  const bigTable = [
    "| ColA | ColB |",
    "| --- | --- |",
    "| r1 | v1 |",
    "| r2 | v2 |",
    "| r3 | v3 |",
    "| r4 | v4 |",
    "| r5 | v5 |",
    "| r6 | v6 |",
  ].join("\n");
  const raw = [
    "先说结论：关键问题在 `src/journal/sync.js`。",
    bigCode,
    shortErr,
    bigTable,
    "最后验证：单测全部通过。",
  ].join("\n\n");

  const prepared = prepareReplyForSummary(raw, { head: 200, tail: 200 });
  assert.ok(prepared.includes("先说结论：关键问题在 `src/journal/sync.js`。"), prepared);
  assert.ok(prepared.includes("[代码块]"), prepared);
  assert.ok(prepared.includes("ERR_FAIL: line 12"), prepared);
  assert.ok(prepared.includes("（略 4 行表格）"), prepared);
  assert.ok(prepared.includes("最后验证：单测全部通过。"), prepared);
});

test("buildTurnConclusionPrompt handles all 4 styles and auto-appends task/reply when custom omits placeholders", () => {
  for (const style of ["balanced", "concise", "structured"]) {
    assert.ok(CONCLUSION_STYLES[style]);
    const p = buildTurnConclusionPrompt({
      ask: "修一下测试",
      reply: "已经改好了 `src/journal/conclusion.js`，单测通过。",
      mode: "brief",
      cfg: { conclusionStyle: style, conclusionMaxCode: 90, conclusionMaxQA: 200, summaryPrompt: "带文件名" },
    });
    assert.ok(p.includes("90 字") && p.includes("200 字"), p);
    assert.ok(p.includes("补充要求：带文件名"), p);
  }

  const withSlots = buildTurnConclusionPrompt({
    ask: "提问A",
    reply: "回复B",
    cfg: {
      conclusionStyle: "custom",
      conclusionPromptTemplate: "任务={{task}}; 上限={{codeMax}}/{{qaMax}}; 回复={{reply}}",
      conclusionMaxCode: 88,
      conclusionMaxQA: 188,
    },
  });
  assert.equal(withSlots, "任务=提问A; 上限=88/188; 回复=回复B");

  const withoutSlots = buildTurnConclusionPrompt({
    ask: "提问A",
    reply: "回复B",
    cfg: { conclusionStyle: "custom", conclusionPromptTemplate: "请用一句话输出核心结论。" },
  });
  assert.ok(withoutSlots.includes("请用一句话输出核心结论。"));
  assert.ok(withoutSlots.includes("【任务】\n提问A"));
  assert.ok(withoutSlots.includes("【AI 回复】\n回复B"));

  const defCustom = buildTurnConclusionPrompt({
    ask: "提问A",
    reply: "回复B",
    cfg: { conclusionStyle: "custom" },
  });
  assert.ok(DEFAULT_CUSTOM_CONCLUSION_PROMPT.includes("{{reply}}"));
  assert.ok(defCustom.includes("提问A") && defCustom.includes("回复B"));
});

test("parseConclusionResponse parses JSON, embedded JSON, plain text in custom mode, and rejects degenerate results", () => {
  const fenced = "```json\n{\"task\":\"修总结层\",\"result\":\"抽出 conclusion.js，单测通过\",\"kind\":\"code\"}\n```";
  const p1 = parseConclusionResponse(fenced, { mode: "brief", cfg: { conclusionMaxCode: 65 } });
  assert.equal(p1.kind, "code");
  assert.equal(p1.task, "修总结层");
  assert.equal(p1.result, "抽出 conclusion.js，单测通过");

  const noisy = "好的，结果如下：{\"result\":\"根因是截断逻辑写死，已改为读取配置上限。\",\"kind\":\"qa\"} 希望有帮助。";
  const p2 = parseConclusionResponse(noisy, { mode: "standard", cfg: { conclusionMaxQA: 160 } });
  assert.equal(p2.kind, "qa");
  assert.equal(p2.task, "");
  assert.equal(p2.result, "根因是截断逻辑写死，已改为读取配置上限。");

  const degenerate = JSON.stringify({ task: "修 bug", result: "已完成", kind: "code" });
  const p3 = parseConclusionResponse(degenerate, { mode: "brief" });
  assert.equal(p3.result, "");

  const plainCustom = parseConclusionResponse("结论：新增了独立总结层，单测全绿。", {
    cfg: { conclusionStyle: "custom", conclusionMaxQA: 160 },
    allowPlainText: true,
  });
  assert.equal(plainCustom.result, "新增了独立总结层，单测全绿。");
});

test("summarizeTurn, summarizeMerge, previewConclusion, conclusionGuidanceForAutoLog, and fallbackConclusion work end-to-end", async () => {
  let seenPrompt = "";
  const mockModel = async (prompt) => {
    seenPrompt = prompt;
    if (prompt.includes("合并成")) return "独立总结层已落地并通过单测，Windows 端尚待实机验证。";
    return JSON.stringify({ task: "抽离总结层", result: "改动：conclusion.js；结果：单测通过；遗留：Windows 未测", kind: "code" });
  };

  const turn = await summarizeTurn({
    ask: "请把结论总结抽象成单独一层",
    reply: "已新增 src/journal/conclusion.js，npm test 通过，Windows 真机未测。",
    mode: "brief",
    cfg: { conclusionStyle: "structured", conclusionMaxCode: 100 },
    runModel: mockModel,
  });
  assert.equal(turn.kind, "code");
  assert.ok(turn.result.includes("改动：conclusion.js"));
  assert.ok(seenPrompt.includes("改动：…；结果：…"));

  const merged = await summarizeMerge({
    previous: "此前完成方案调研。",
    rounds: [{ n: 2, summary: "抽出 conclusion.js 并通过单测" }],
    cfg: { conclusionMaxMerge: 150, summaryPrompt: "保留平台边界" },
    runModel: mockModel,
  });
  assert.ok(seenPrompt.includes("总长不超过 150 字") && seenPrompt.includes("补充要求：保留平台边界"));
  assert.ok(merged.text.includes("独立总结层已落地并通过单测"));

  const preview = await previewConclusion({ conclusionStyle: "balanced" }, { runModel: mockModel });
  assert.equal(preview.mode, "brief");
  assert.ok(preview.ms >= 0 && preview.result.includes("conclusion.js"));

  const guidance = conclusionGuidanceForAutoLog({
    conclusionStyle: "custom",
    conclusionPromptTemplate: "只写改动文件和测试状态\n{{reply}}",
    summaryPrompt: "用中文",
  });
  assert.ok(guidance.includes("只写改动文件和测试状态") && guidance.includes("用中文"));

  const fb = fallbackConclusion({
    ask: "这个为什么会失败？",
    said: "先说结论：因为缺少权限，所以接口返回 403。",
    cfg: { conclusionMaxQA: 160 },
  });
  assert.equal(fb.kind, "qa");
  assert.ok(fb.result.includes("缺少权限"));

  assert.equal(prepareTaskForSummary("   "), "");
});

}

// --- merged from conclusion-record.test.mjs ---
{
// 💬 结论取「这一轮最后的落点」，而不是回复开头那段铺垫。
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { conclusionSentence, answerConclusion, conclusionKind, oneSentenceConclusion, syncSessionEntry, sampleReplyForSummary } = await import('../src/journal/index.js');

const BRIEF = '- DOING 修复缓存 ^ad-tail';

test('explicit conclusion block wins and drops the label the line already carries', () => {
  const reply = '这篇内容不少，我按它的论证顺序讲。原文是 Anthropic Research 的研究博客。\n\n第一节讲上下文容量。\n\n第二节讲记忆分层。\n\n结论：1M 上下文不是记忆，真正缺的是取舍与召回机制。';
  assert.equal(conclusionSentence(reply, 90), '1M 上下文不是记忆，真正缺的是取舍与召回机制。');
});

test('long replies record the tail instead of the opening paragraph', () => {
  const reply = '我先把日志扫了一遍。\n\n发现解析器把多字节字符截断了，已经改成按字符切。\n\n测试全部通过，发布环境还没验证。';
  assert.equal(conclusionSentence(reply, 90), '测试全部通过，发布环境还没验证。');
});

test('closing questions and next-step offers are skipped', () => {
  const reply = '先看日志。\n\n解析器已改成按字符切分，单元测试 12/12 通过。\n\n需要我现在打包发版吗？';
  assert.equal(conclusionSentence(reply, 90), '解析器已改成按字符切分，单元测试 12/12 通过。');
  const nextStep = '先看日志。\n\n单元测试 12/12 通过。\n\n要不要我顺手把旧缓存也清一遍？';
  assert.equal(conclusionSentence(nextStep, 90), '单元测试 12/12 通过。');
});

test('a single-paragraph reply keeps its opening because that is all it has', () => {
  const reply = '这篇内容不少，我按它的论证顺序讲。';
  assert.equal(conclusionSentence(reply, 90), '这篇内容不少，我按它的论证顺序讲。');
});

test('all-tail-noise replies fall back to the last paragraph rather than the opening', () => {
  const reply = '好的。\n\n第一步先看日志。\n\n接下来可以跑一遍测试，需要我继续就说一声。';
  assert.equal(conclusionSentence(reply, 90), '第一步先看日志。');
});

test('unpolished brief records use the tail conclusion, not the reply opening', () => {
  const said = '我先把日志扫了一遍。\n\n发现解析器把多字节字符截断了，已经改成按字符切。\n\n测试全部通过，发布环境还没验证。';
  const note = syncSessionEntry(BRIEF, { sid: 'tail-session', blockId: 'ad-tail', detail: 'brief', granularity: 'round', rounds: [{ n: 1, ask: '修一下日志解析', said }] }).text;
  const line = note.split('\n').find((l) => l.includes('第1轮：'));
  assert.ok(line.includes('**结论**：测试全部通过，发布环境还没验证。'), line);
  assert.ok(!line.includes('我先把日志扫了一遍'), line);
});

test('polished summaries are still recorded verbatim', () => {
  const note = syncSessionEntry(BRIEF, { sid: 'tail-session', blockId: 'ad-tail', detail: 'brief', granularity: 'round', rounds: [{ n: 1, ask: '修一下日志解析', said: '开头铺垫。\n\n结尾。', summary: '日志解析按字符切分，12/12 通过' }] }).text;
  assert.ok(note.includes('**结论**：日志解析按字符切分，12/12 通过'), note);
});

test('user questions still summarize from the beginning', () => {
  const ask = '这篇 Anthropic Research 的博客到底讲了什么？我想知道结论。';
  assert.ok(!oneSentenceConclusion(ask, 90).startsWith('我想知道结论'));
  assert.ok(oneSentenceConclusion(ask, 90).startsWith('这篇 Anthropic Research 的博客到底讲了什么？'));
});

test('rounds are classified from how they were asked, coding when unsure', () => {
  assert.equal(conclusionKind('这个自动记录的 fallback 机制是什么样的？', '只有本地兜底，没有换 CLI。'), 'qa');
  assert.equal(conclusionKind('帮我改一下设置页那三行', '已经加好了。'), 'code');
  assert.equal(conclusionKind('能修一下这个吗？', '已修复，测试通过。'), 'code');
  assert.equal(conclusionKind('这个机制是什么意思？', '看这段代码：\n```js\n1\n```'), 'qa');
  assert.equal(conclusionKind('目前来看，大模型公司没有真正的定价权。', '所以更准确的说法是计价方式的问题。'), 'code');
  assert.equal(conclusionKind('', ''), 'code');
});

test('Q&A conclusions keep the judgement paragraph instead of the closing tangent', () => {
  const reply = '## 一、先说清现状\n\n自动记录现在的兜底只有本地规则。\n\n**推荐：有限 failover，不做无限重试**\n\n- 链路：主 CLI → 第二个 CLI → API。\n\n**没有验证的部分**：真实 CLI 撞限额时的切换、设置页新增那三行的视觉、Windows。\n\n如果你希望我在「马自立」里安装一份并热重载，说一声。';
  assert.equal(answerConclusion(reply, 160), '推荐：有限 failover，不做无限重试');
  const tangent = '## 一\n\n第一个问题低于三成的，基本可以往下聊。\n\n第二个问题低于一成的，基本就是在用公开榜单自嗨。\n\n顺带一句，上一个问题里的链接，群公告确实是常用位置。';
  assert.ok(!answerConclusion(tangent, 160).includes('顺带'), answerConclusion(tangent, 160));
  assert.ok(answerConclusion(tangent, 160).includes('公开榜单'), answerConclusion(tangent, 160));
});

test('Q&A records keep the judgement, coding records keep the status line', () => {
  const long = '先说结论：主号放 github 链接不会直接限流，但会压低初始推荐，而且一旦被判定为导流，后续每条笔记的初始分配都会受影响。\n\n'
    + '要真放，最稳的验证方式是拿小号先试，观察一周笔记的初始播放量有没有异常，再决定要不要放到主号上。';
  const base = '- DOING 小红书限流 ^ad-kind';
  const write = (ask) => syncSessionEntry(base, { sid: 'k1', blockId: 'ad-kind', detail: 'brief', granularity: 'round', rounds: [{ n: 1, ask, said: long }] }).text;
  const qaLine = write('小红书主页放 github 链接会被限流吗').split('\n').find((l) => l.includes('第1轮：'));
  const codeLine = write('帮我改一下首页的链接位置').split('\n').find((l) => l.includes('第1轮：'));
  assert.ok(qaLine.includes('先说结论') && qaLine.includes('初始分配都会受影响'), qaLine);
  assert.ok(!qaLine.includes('小号先试'), qaLine);
  assert.ok(!codeLine.includes('先说结论') && codeLine.includes('小号先试'), codeLine);
});

test('a model-provided kind overrides the local guess and its length budget', () => {
  const note = syncSessionEntry(BRIEF, { sid: 'tail-session', blockId: 'ad-tail', detail: 'brief', granularity: 'round', rounds: [{ n: 1, ask: '帮我修一下缓存', said: '开头铺垫。\n\n这一轮的判断是：缓存 key 少了项目维度，已补上并回归通过。', summary: '缓存 key 少了项目维度，已补上并回归通过', kind: 'qa' }], qaMax: 160 }).text;
  assert.ok(note.includes('**结论**：缓存 key 少了项目维度，已补上并回归通过'), note);
});

test('caveat and closing paragraphs are skipped even when they sit last', () => {
  const reply = '缓存已经改好。\n\n验证：npm test 通过，构建通过。\n\n**没有验证的**：真实 CLI 撞限额时的切换、设置页新增那行的视觉。\n\n要我现在装上吗？';
  const out = conclusionSentence(reply, 65);
  assert.ok(!out.includes('撞限额'), out);
  assert.ok(out.includes('通过'), out);
});

test('a tangent sentence inside the same paragraph is dropped', () => {
  const reply = '不管有没有提醒，都别指望公告本身能通知到人。\n\n改完公告，在群里另发一条消息提醒一下（能 @ 就 @），公告只当「常驻信息位」。顺带一句，上一个问题里提到的链接，群公告确实是运营者常用的位置。';
  const out = answerConclusion(reply, 160);
  assert.ok(!out.includes('顺带'), out);
  assert.ok(out.includes('常驻信息位'), out);
});

test('a model answer that only repeats the kind falls back to the local conclusion', () => {
  const said = '先说结论：1M 上下文不等于记忆，记忆是取舍与召回。\n\n窗口再大，模型也不会自动知道该记住哪一句。';
  const note = syncSessionEntry('- DOING 上下文与记忆 ^ad-kind2', { sid: 'k2', blockId: 'ad-kind2', detail: 'brief', granularity: 'round',
    rounds: [{ n: 1, ask: '1M 上下文等于记忆吗', said, summary: 'qa', kind: 'qa' }] }).text;
  const line = note.split('\n').find((l) => l.includes('第1轮：'));
  assert.ok(!/(?:\*\*结论\*\*|结论)：qa\b/.test(line), line);
  assert.ok(line.includes('不等于记忆'), line);
});

test('sampleReplyForSummary keeps short text intact and keeps head + tail for long replies', () => {
  const short = '先说结论：缓存命中率已恢复。';
  assert.equal(sampleReplyForSummary(short, { head: 20, tail: 20 }), short);
  const long = '开头核心判断：因为索引键漏了工作区前缀导致串库。' + '中间细节。'.repeat(80) + '结尾验证状态：单测与构建全部通过。';
  const sampled = sampleReplyForSummary(long, { head: 30, tail: 25 });
  assert.ok(sampled.includes('开头核心判断：因为索引键漏了工作区前缀'), sampled);
  assert.ok(sampled.includes('……（中略）……'), sampled);
  assert.ok(sampled.includes('结尾验证状态：单测与构建全部通过。'), sampled);
});

test('standard mode respects custom qaMax and codeMax instead of hardcoded caps', () => {
  const longQa = '判断依据：' + '详细解释'.repeat(50) + '完。';
  const noteQa = syncSessionEntry(BRIEF, {
    sid: 'std-qa',
    blockId: 'ad-tail',
    detail: 'standard',
    granularity: 'round',
    qaMax: 240,
    rounds: [{ n: 1, ask: '为什么会这样？', said: longQa, summary: longQa, kind: 'qa' }],
  }).text;
  const qaLine = noteQa.split('\n').find((l) => l.includes('第1轮：') && !l.includes('❓'));
  assert.ok(qaLine && [...qaLine].length > 170, noteQa);

  const longCode = '修复点：' + '模块调整'.repeat(38) + '已验证。';
  const noteCode = syncSessionEntry(BRIEF, {
    sid: 'std-code',
    blockId: 'ad-tail',
    detail: 'standard',
    granularity: 'round',
    codeMax: 180,
    rounds: [{ n: 1, ask: '改一下代码', said: longCode, summary: longCode, kind: 'code' }],
  }).text;
  const codeLine = noteCode.split('\n').find((l) => l.includes('第1轮：') && !l.includes('❓'));
  assert.ok(codeLine && [...codeLine].length > 130, noteCode);

  const multiClause = '改动：更新 conclusion.js；结果：macOS 测试通过；遗留：Windows 未测。';
  const noteStructured = syncSessionEntry(BRIEF, {
    sid: 'std-struct',
    blockId: 'ad-tail',
    detail: 'standard',
    granularity: 'round',
    codeMax: 90,
    rounds: [{ n: 1, ask: '结构化总结测试', said: '原文', summary: multiClause, kind: 'code' }],
  }).text;
  const structLine = noteStructured.split('\n').find((l) => l.includes('第1轮：') && !l.includes('❓'));
  assert.ok(structLine && structLine.includes(multiClause), noteStructured);
});

const engineFooter = [
  "<oai-mem-citation>",
  "<citation_entries>",
  "MEMORY.md:1-2|note=[example]",
  "</citation_entries>",
  "<rollout_ids></rollout_ids>",
  "</oai-mem-citation>",
].join("\n");

test("reply metadata is removed before extracting, sampling, or writing a round", () => {
  const said = `已核对独立部署。\n\n两套后端已经完成本地验证。\n\n${engineFooter}`;
  assert.equal(conclusionSentence(said), "两套后端已经完成本地验证。");
  assert.match(answerConclusion(said), /两套后端已经完成本地验证/);
  assert.doesNotMatch(sampleReplyForSummary(said), /oai-mem-citation|MEMORY\.md/);

  for (const detail of ["brief", "standard", "detailed"]) {
    const output = syncSessionEntry("- DOING 🤖 **核对服务** ^codex-check\n", {
      sid: "test-session", blockId: "codex-check", detail, granularity: "round",
      rounds: [{ n: 1, ask: "请核对服务", said, summary: "</oai-mem-citation>" }],
    }).text;
    assert.match(output, /两套后端已经完成本地验证/);
    assert.doesNotMatch(output, /oai-mem-citation|MEMORY\.md/);
  }
});

test("keeps markup shown inside a fenced example", async () => {
  const { stripReplyMetadata } = await import("../src/journal/index.js");
  const example = ["示例", "```xml", engineFooter, "```"].join("\n");
  assert.equal(stripReplyMetadata(example + '\n::browser-complete{title="Checked the view"}'), example);
});

test("repairs only a matching generated round with a metadata-only result", async () => {
  const { turnMarker } = await import("../src/journal/index.js");
  const sid = "test-session";
  const own = turnMarker(sid, 2);
  const foreign = turnMarker("other-session", 3);
  const original = [
    "- DOING 🤖 **核对服务** ^codex-check",
    `\t- 第4轮：保留手写结论。 ${turnMarker(sid, 4)}`,
    `\t- 第3轮：\\</oai-mem-citation> ${foreign}`,
    `\t- 第2轮：\\</oai-mem-citation> ${own}`,
  ].join("\n");
  const args = { sid, blockId: "codex-check", granularity: "round",
    rounds: [{ n: 2, said: `已经完成验收。\n\n${engineFooter}` }, { n: 4, said: "不应覆盖手写内容。" }] };
  const text = syncSessionEntry(original, args).text;
  assert.equal(text, original.replace(`第2轮：\\</oai-mem-citation> ${own}`, `第2轮：已经完成验收。 ${own}`));
  assert.equal(syncSessionEntry(text, args).text, text);
});

}

// --- merged from summary-links.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const J = await import('../src/journal/index.js');
const url='https://example.com/documentation/very-long-reference-page?section=tracking&token=example';
const file='/Users/example/Documents/Very Long Project Folder/implementation-notes.md';
test('brief summaries shorten address labels while keeping full working targets beyond the text cap',()=>{
 const out=J.syncSessionEntry('- DOING 测试 ^ad-links',{sid:'links',blockId:'ad-links',rounds:[{n:1,ask:'参考 '+url+' 完成修复',said:'已检查 `'+file+'`，尚未发布'}]}).text;
 assert.ok(out.includes(`[🔗](${url})`),out);assert.ok(out.includes('[🔗](file:///Users/example/Documents/Very%20Long%20Project%20Folder/implementation-notes.md)'),out);
 assert.ok(!out.includes('参考 '+url));assert.ok(out.includes('尚未发布'));
});
test('existing readable links stay readable and URLs with parentheses remain clickable',()=>{
 const out=J.oneSentenceConclusion(`已参考 [官方文档](${url}) 完成校验。`,90);
 assert.ok(out.includes(`[官方文档](${url})`),out);
 const nested='https://example.com/reference/function(call)?mode=complete';
 const text=J.oneSentenceConclusion('详见（'+nested+'），尚未发布。',90);
 assert.ok(text.includes('[🔗](https://example.com/reference/function%28call%29?mode=complete)'),text);assert.ok(text.includes('尚未发布'));
});
test('detailed excerpts keep original addresses as evidence',()=>{
 const out=J.syncSessionEntry('- DOING 测试 ^ad-links',{sid:'links',blockId:'ad-links',detail:'detailed',granularity:'round',rounds:[{n:1,ask:'查看 '+url,said:'完整地址：'+file}]}).text;
 assert.ok(out.includes(url));assert.ok(out.includes(file));
});
test('long numeric URL targets and a machine path followed by a colon remain intact',()=>{
 const value='https://example.com/document/'+ '12345678901234567890' +'?resource=unchanged';
 assert.ok(J.oneSentenceConclusion('已验证 '+value+'，尚未发布。',80).includes(`[🔗](${value})`));
 const path='/Users/example/claude/agent-deck';
 const out=J.summaryText('任务位置 '+path+': 完成修复',80);
 assert.ok(out.includes(`[🔗](file://${path}):`),out);
});
test('Windows long paths, UNC shares, and percent signs become valid file URIs',()=>{
 const winLong='\\\\?\\C:\\Users\\Alice\\Project Alpha\\100%done.md';
 const outWin=J.oneSentenceConclusion('已完成 `'+winLong+'`，可以交付。',90);
 assert.ok(outWin.includes('[🔗](file:///C:/Users/Alice/Project%20Alpha/100%25done.md)'),outWin);
 const unc='\\\\srv\\share\\team\\report 100%.md';
 const outUnc=J.oneSentenceConclusion('查看 `'+unc+'`，等待确认。',90);
 assert.ok(outUnc.includes('[🔗](file://srv/share/team/report%20100%25.md)'),outUnc);
});

}
