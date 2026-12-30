// Consolidated test suite: tracking-adapters-batch-b.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from grok-bot-sessions.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { test } = await import('node:test');



const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-grokbot-test-"));
process.env.HOME = tmpRoot;

const GB = await import("../src/adapters/grok-bot-sessions.js");
const { AgentUsage, USAGE_CACHE_VERSION } = await import("../src/tracking/readers.js");
const { conversationMessages, conversationTitle, conversationMarkdown, readConversation, archiveConversation } = await import("../src/delegation/conversation.js");
const J = await import("../src/journal/index.js");
const { AGENTS, AGENT_ORDER, DEFAULTS, dayKeyToday, startOfDay } = await import("../src/constants.js");
const { getAgentCapability, usesDeckSessionLink } = await import("../src/agent-registry.js");
const { AGENT_APPS } = await import("../src/delegation/delegation.js");
const { AgentDeckSettingsTab } = await import("../src/ui/settings/settings.js");
const { AGENT_IMAGES } = await import("../src/plugin/agent-assets.js");
const { AutoLog } = await import("../src/journal/autolog.js");

function writeSandBlob(dir, key, value, schemaVersion = 1) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, GB.encodeSandBlobKey(key));
  fs.writeFileSync(file, JSON.stringify({ schemaVersion, value }), "utf8");
  return file;
}

test("grokbot constants, registry, assets and cache version are wired", () => {
  assert.ok(AGENT_ORDER.includes("grokbot"));
  assert.equal(AGENTS.grokbot.trackingOnly, true);
  assert.equal(AGENTS.grokbot.desktopOnly, true);
  assert.equal(DEFAULTS.agents.grokbot, true);
  assert.equal(DEFAULTS.autoLogAgents.grokbot, true);
  assert.deepEqual(DEFAULTS.grokBotTrackedBotIds, []);
  assert.ok(USAGE_CACHE_VERSION >= 11);
  assert.equal(getAgentCapability("grokbot").trackingOnly, undefined);
  assert.equal(getAgentCapability("grokbot").desktopHandoffOnly, true);
  assert.equal(getAgentCapability("grokbot").delegate, false);
  assert.equal(usesDeckSessionLink("grokbot"), true);
  assert.equal(AGENT_APPS.grokbot.bundle, "com.anysphere.sand");
  assert.equal(AGENT_APPS.grokbot.url, "grokbot://");
  assert.ok(AGENT_IMAGES.grokbot);
  assert.ok(fs.existsSync(new URL("../assets/agents/grokbot.png", import.meta.url)));
});

test("decodeSandBlobKey / encodeSandBlobKey roundtrips real Sand keys", () => {
  const keys = [
    "sand.client.slice.client-meta.account-slot",
    "sand.client.slice.account.grok%7Cuser_01M4GA3Q9T6ZH4BVVVGTMNJ476.roster.last-roster",
    "sand.client.slice.account.grok%7Cuser_01M4GA3Q9T6ZH4BVVVGTMNJ476.transcript.replicas.2d963dde-269f-4234-bb26-7992492ba003",
  ];
  for (const k of keys) {
    const fname = GB.encodeSandBlobKey(k);
    assert.ok(fname.endsWith(".blob"));
    assert.equal(GB.decodeSandBlobKey(fname), k);
  }
  assert.equal(GB.decodeSandBlobKey("invalid!file.txt"), "");
});

test("discoverGrokBotStorage sorts active bots before hidden and respects active account slot", () => {
  const pDir = path.join(tmpRoot, "discover-case");
  const acct1 = "grok|user_active";
  const acct2 = "grok|user_old";
  writeSandBlob(pDir, "sand.client.slice.client-meta.account-slot", acct1, 1);
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct2)}.roster.last-roster`, {
    rows: [{ id: "bot-old", name: "Old Bot", lastActivityAt: 9999999999999 }],
  }, 4);
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct1)}.roster.last-roster`, {
    rows: [
      { id: "bot-hidden", name: "Hidden Bot", isHiddenFromSidebar: true, lastActivityAt: 5000 },
      { id: "bot-boss", name: "boss", isHiddenFromSidebar: false, lastActivityAt: 4000 },
      { id: "bot-muse", name: "缪斯", isHiddenFromSidebar: false, lastActivityAt: 6000 },
    ],
  }, 4);
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct1)}.transcript.replicas.bot-boss`, {
    entries: [],
    persistedAt: 4000,
  });

  const found = GB.discoverGrokBotStorage({ persistenceDir: pDir });
  assert.equal(found.accountId, acct1);
  assert.deepEqual(found.bots.map((b) => b.id), ["bot-muse", "bot-boss", "bot-hidden"]);
  assert.ok(found.bots.find((b) => b.id === "bot-boss").transcriptPath.endsWith(".blob"));
});

test("AgentUsage tracks only selected grokBotTrackedBotIds, avoids token estimation, and prunes unselected", async () => {
  const pDir = path.join(tmpRoot, "usage-case");
  const acct = "grok|user_1";
  const now = Date.now();
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const t0 = Math.max(dayStart.getTime() + 1000, now - 5 * 60000);
  writeSandBlob(pDir, "sand.client.slice.client-meta.account-slot", acct, 1);
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct)}.roster.last-roster`, {
    rows: [
      { id: "bot-boss", name: "boss", createdAt: t0 - 1000, lastActivityAt: t0 + 120000, awaitingUserResponse: null },
      { id: "bot-noise", name: "Noise Group", isGroup: true, createdAt: t0, lastActivityAt: t0 + 60000 },
    ],
  }, 4);

  // Older unanswered user-form followed by newer answered turn should settle to "wait", not stick in "needs-approval".
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct)}.transcript.replicas.bot-boss`, {
    persistedAt: t0 + 120000,
    entries: [
      { kind: "send-message", id: "t0s1", message: { type: "user-form", formRequest: { title: "登录 Boss" } }, timestampMs: t0 - 10 * 86400000, seq: 1 },
      { kind: "message", id: "t1u", role: "user", content: "看下今天简历回复", timestampMs: t0, seq: 2 },
      { kind: "send-message", id: "t1s3", message: { type: "text", content: "今天有 2 个回复。" }, timestampMs: t0 + 120000, seq: 3 },
      { kind: "send-message", id: "t1s4", message: { type: "widget", widget: { prompt: "要发简历给邵先生吗？", options: [{ label: "发送" }] } }, timestampMs: t0 + 125000, seq: 4 },
    ],
  });
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct)}.transcript.replicas.bot-noise`, {
    persistedAt: t0 + 60000,
    entries: [
      { kind: "message", id: "n1u", role: "user", content: "群聊测试", timestampMs: t0, seq: 1 },
      { kind: "send-message", id: "n1s2", author: { id: "a1", name: "Helper" }, message: { type: "text", content: "收到" }, timestampMs: t0 + 60000, seq: 2 },
    ],
  });

  // 1) Default empty grokBotTrackedBotIds tracks nothing
  const usageEmpty = new AgentUsage({
    cfg: { dayCutoff: 0 },
    settings: { agents: { grokbot: true }, grokBotTrackedBotIds: [], grokBotPersistenceDir: pDir },
  });
  await usageEmpty.scan({ agent: "grokbot" });
  assert.equal(usageEmpty.meta.size, 0);

  // 2) Select only bot-boss
  const settings = { agents: { grokbot: true }, grokBotTrackedBotIds: ["bot-boss"], grokBotPersistenceDir: pDir };
  const usage = new AgentUsage({ cfg: { dayCutoff: 0 }, settings });
  const touched = await usage.scan({ agent: "grokbot" });
  const today = dayKeyToday({ dayCutoff: 0 });
  assert.ok(touched.has(today));
  assert.equal(usage.meta.has("bot-boss"), true);
  assert.equal(usage.meta.has("bot-noise"), false);

  const meta = usage.meta.get("bot-boss");
  assert.equal(meta.agent, "grokbot");
  assert.equal(meta.title, "boss");
  assert.equal(meta.cwd, "");
  assert.equal(meta.out, 0);
  assert.equal(meta.fresh, 0);
  assert.equal(meta.cached, 0);
  assert.equal(meta.state, "wait");
  assert.ok(meta.startedAt >= t0 - 1000, "startedAt uses first ingested today entry rather than old bot createdAt");
  assert.equal(meta.turns, 1);
  assert.equal(meta.rounds[0].ask, "看下今天简历回复");
  assert.equal(meta.rounds[0].said, "要发简历给邵先生吗？");

  const summary = usage.summary(today);
  assert.equal(summary.by.grokbot.sessions, 1);
  assert.equal(summary.by.grokbot.out, 0);
  assert.ok(summary.by.grokbot.wall >= 2);

  // 3) Cache roundtrip preserves grokbot session
  const cacheFile = path.join(tmpRoot, "usage-cache.json.gz");
  await usage.saveCache(cacheFile);
  const restored = new AgentUsage({ cfg: { dayCutoff: 0 }, settings });
  assert.equal(await restored.loadCache(cacheFile), true);
  assert.equal(restored.meta.get("bot-boss").title, "boss");

  // 4) Unselecting bot-boss prunes it cleanly
  restored.settings.grokBotTrackedBotIds = [];
  await restored.scan({ agent: "grokbot" });
  assert.equal(restored.meta.has("bot-boss"), false);
  assert.equal(restored.summary(today), null);
});

test("Grok Bot conversation reading, archiving, and journal link/block IDs work end-to-end", async () => {
  const pDir = path.join(tmpRoot, "conv-case");
  const acct = "grok|user_conv";
  const t0 = Date.now() - 60000;
  writeSandBlob(pDir, "sand.client.slice.client-meta.account-slot", acct, 1);
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct)}.roster.last-roster`, {
    rows: [{ id: "bot-legal", name: "法理", createdAt: t0, lastActivityAt: t0 + 20000 }],
  }, 4);
  const trFile = writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct)}.transcript.replicas.bot-legal`, {
    persistedAt: t0 + 20000,
    entries: [
      { kind: "user-attachment", id: "ua1", file_name: "合同.pdf", secondaryText: "1.2MB", timestampMs: t0, seq: 1 },
      { kind: "message", id: "u1", role: "user", content: "帮我审一下第一条", timestampMs: t0 + 1000, seq: 2 },
      { kind: "send-message", id: "s1", message: { type: "text", content: "第一条违约金比例偏高。" }, timestampMs: t0 + 10000, seq: 3 },
      { kind: "send-message", id: "s2", message: { type: "attachment", file_name: "修订版.docx" }, timestampMs: t0 + 20000, seq: 4 },
    ],
  });

  const msgs = conversationMessages("grokbot", fs.readFileSync(trFile, "utf8"));
  assert.equal(msgs.length, 4);
  assert.ok(msgs[0].text.includes("合同.pdf"));
  assert.equal(msgs[2].text, "第一条违约金比例偏高。");
  assert.ok(msgs[3].text.includes("修订版.docx"));

  const created = new Map();
  const mockPlugin = {
    jobs: {},
    usage: { files: new Map([[`${trFile}#bot-legal`, { path: `${trFile}#bot-legal`, agent: "grokbot", sid: "bot-legal" }]]) },
    app: {
      vault: {
        getAbstractFileByPath: (p) => created.get(p) || null,
        createFolder: async (p) => { created.set(p, { path: p }); },
        create: async (p, content) => { const f = { path: p, content }; created.set(p, f); return f; },
        read: async (f) => f.content,
        modify: async (f, content) => { f.content = content; },
      },
    },
  };
  const readBack = await readConversation(mockPlugin, { agent: "grokbot", sid: "bot-legal" });
  assert.equal(readBack.length, 4);
  assert.equal(conversationTitle({ agent: "grokbot", sid: "bot-legal", title: "法理" }, readBack), "法理");
  const md = conversationMarkdown({ agent: "grokbot", sid: "bot-legal", title: "法理" }, readBack);
  assert.ok(md.includes("# 法理"));
  assert.ok(md.includes("Agent：grokbot"));
  const archived = await archiveConversation(mockPlugin, { agent: "grokbot", sid: "bot-legal", title: "法理" });
  assert.ok(archived.path.includes("-grokbot-"));

  const line = J.linkLine("  ", "grokbot", "法理", "bot-legal");
  assert.ok(line.includes("agent=grokbot"));
  assert.equal(J.parseLink(line).agent, "grokbot");
  assert.equal(J.parseLink(line).sid, "bot-legal");
  const bid = J.makeBlockId("bot-legal", "grokbot", "review");
  assert.ok(bid.startsWith("grokbot-review-"));
  assert.ok(J.isDeckBlockId(bid));
});

test("Settings Recording page renders multi-select Grok Bot filter and updates grokBotTrackedBotIds", async () => {
  const pDir = path.join(tmpRoot, "settings-case");
  const acct = "grok|user_set";
  writeSandBlob(pDir, "sand.client.slice.client-meta.account-slot", acct, 1);
  writeSandBlob(pDir, `sand.client.slice.account.${encodeURIComponent(acct)}.roster.last-roster`, {
    rows: [
      { id: "bot-1", name: "boss", lastActivityAt: 2000 },
      { id: "bot-2", name: "old", isHiddenFromSidebar: true, lastActivityAt: 1000 },
    ],
  }, 4);

  class El {
    constructor(tag = "div", opts = {}) {
      this.tag = tag;
      this.className = opts.cls || "";
      this._textContent = opts.text || "";
      this.dataset = {};
      this.attrs = { ...(opts.attr || {}) };
      this.children = [];
      this.style = { setProperty() {} };
      this.ownerDocument = { createElement: (t) => new El(t) };
    }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v ?? ""); if (this._textContent === "") this.children = []; }
    createDiv(opts = {}) { return this.append(new El("div", opts)); }
    createSpan(opts = {}) { return this.append(new El("span", opts)); }
    createEl(tag, opts = {}) { return this.append(new El(tag, opts)); }
    append(child) {
      if (child && typeof child === "object") child.parentElement = this;
      this.children.push(child);
      return child;
    }
    appendChild(child) { return this.append(child); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    get classList() {
      const self = this;
      return {
        add(...cs) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          for (const c of cs) if (c) set.add(c);
          self.className = [...set].join(" ");
        },
        remove(...cs) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          for (const c of cs) set.delete(c);
          self.className = [...set].join(" ");
        },
        toggle(cls, force) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          const on = force === undefined ? !set.has(cls) : !!force;
          if (on) set.add(cls); else set.delete(cls);
          self.className = [...set].join(" ");
        },
        contains(cls) { return self.className.split(/\s+/).includes(cls); },
      };
    }
    querySelector(sel) {
      const clean = sel.replace(/^:scope\s*>\s*/, "");
      const cls = clean.startsWith(".") ? clean.slice(1) : "";
      for (const ch of this.children) {
        if (!ch || typeof ch !== "object") continue;
        if (cls && ch.classList?.contains(cls)) return ch;
        const found = ch.querySelector?.(sel);
        if (found) return found;
      }
      return null;
    }
    all() { return [this, ...this.children.filter((c) => c && typeof c.all === "function").flatMap((c) => c.all())]; }
    addEventListener() {}
  }

  let saved = 0;
  let scanned = [];
  const settings = structuredClone(DEFAULTS);
  settings.grokBotPersistenceDir = pDir;
  const plugin = {
    settings,
    usage: { meta: new Map(), files: new Map(), errors: [] },
    store: { days: {} },
    agentEnabled: (id) => settings.agents[id] !== false,
    isPrimary: (id) => settings.primaryAgents.includes(id),
    saveSettings: () => { saved++; },
    scanNow: (_force, opts) => { scanned.push(opts); },
    watchGrokBotPersistence: () => {},
  };
  const tab = new AgentDeckSettingsTab({}, plugin);
  const body = new El();
  tab.renderRecord(body);

  const grokCard = body.all().find((el) => el.dataset?.agent === "grokbot");
  assert.ok(grokCard, "Grok Bot has its own card");
  const picker = grokCard.all().find((el) => el.classList.contains("ad-grokbot-picker"));
  assert.ok(picker, "Bot picker is nested directly inside the Grok Bot card");
  const botBtns = () => picker.all().filter((el) => el.tag === "button" && el.attrs["data-bot-id"]);
  assert.equal(botBtns().length, 1, "hidden bots are collapsed by default");
  assert.equal(botBtns()[0].attrs["aria-pressed"], "false");

  const showHiddenBtn = picker.all().find((el) => el.tag === "button" && el.classList.contains("ad-linkbtn"));
  assert.ok(showHiddenBtn);
  showHiddenBtn.onclick();
  assert.equal(botBtns().length, 2, "hidden bots appear after toggling");

  await botBtns()[0].onclick();
  assert.deepEqual(settings.grokBotTrackedBotIds, ["bot-1"]);
  assert.equal(botBtns()[0].attrs["aria-pressed"], "true");
  assert.equal(saved, 1);
  assert.deepEqual(scanned, [{ agent: "grokbot" }]);

  // Verify streamlined Recording settings keep showTimeRange & projectWikiLink under recording-more
  // while retiring the legacy record-rules subsection.
  assert.equal(body.all().find((el) => el.dataset?.section === "record-rules"), undefined, "legacy record-rules subsection is retired");
  const recordingMore = body.all().find((el) => el.dataset?.section === "recording-more");
  assert.ok(recordingMore, "recording-more subsection renders inside Recording settings");
  assert.equal(settings.recordRules.showTimeRange, false, "default timing scheme is Spiral child mode");
  const legacyTimingBtn = recordingMore.all().find((el) => el.tag === "button" && el.textContent === "行首 HH:MM-HH:MM（传统）");
  const childTimingBtn = recordingMore.all().find((el) => el.tag === "button" && el.textContent === "子块 ⏱（默认 · 与螺旋日程一致）");
  assert.ok(legacyTimingBtn && childTimingBtn, "two selectable session timing buttons render under recording-more");
  legacyTimingBtn.onclick();
  assert.equal(settings.recordRules.showTimeRange, true);
  childTimingBtn.onclick();
  assert.equal(settings.recordRules.showTimeRange, false);
  const wikiLinkRow = recordingMore.all().find((el) => el.textContent === "项目前缀加双链（[[项目]]）")?.parentElement?.parentElement;
  const wikiLinkToggle = wikiLinkRow?.all().find((el) => el.classList.contains("ad-switch"));
  assert.ok(wikiLinkToggle, "projectWikiLink toggle remains accessible under recording-more");
  wikiLinkToggle.onclick();
  assert.equal(settings.recordRules.projectWikiLink, true);
});

test("AutoLog prefixes Grok Bot titles with 'bot -> title' and auto-marks DONE after long idle", async () => {
  const today = dayKeyToday({ dayCutoff: 0 });
  let noteText = "---\n## 进行中\n\n---\n## 还要做\n\n---\n## 已完成\n\n---\n";
  const file = { path: `日记/${today}.md`, extension: "md" };
  const settings = structuredClone(DEFAULTS);
  settings.autoLog = true;
  settings.autoLogGrokBotDoneMinutes = 120;
  settings.autoLogAgents.grokbot = true;

  let currentMin = 10 * 60; // 10:00
  const dayStart = startOfDay(Date.now(), { dayCutoff: 0 });
  const round1At = dayStart + 7 * 3600000;
  const meta = new Map([
    ["bot-boss", { sid: "bot-boss", agent: "grokbot", title: "boss", lastAt: round1At + 15 * 60000, lastText: "已发星元启航简历。", rounds: [{ n: 1, at: round1At, ask: "查看今天回复", said: "已发星元启航简历。" }] }],
  ]);
  const summaryData = {
    wall: 15,
    agent: 15,
    sessions: 1,
    prompts: 1,
    list: [{ sid: "bot-boss", agent: "grokbot", dir: "?", cwd: "", title: "boss", text: "查看今天回复", min: 15, out: 0, fresh: 0, cached: 0, turns: 1, segs: [[7 * 60, 7 * 60 + 15]] }],
  };
  const plugin = {
    settings,
    usage: { meta, archived: new Set(), archivedClaude: new Set(), summary: (d) => (d === today ? summaryData : null) },
    app: {
      vault: {
        getAbstractFileByPath: (p) => (p === file.path ? file : null),
        read: async () => noteText,
        process: async (_f, fn) => { noteText = fn(noteText); },
      },
      workspace: { iterateAllLeaves: () => {} },
    },
    saveSettings: async () => {},
  };

  const al = new AutoLog(plugin);
  al.nowMin = () => currentMin; // 10:00 -> 165 min idle >= 120 min
  assert.equal(al.projectOf({ agent: "grokbot", sid: "bot-boss", title: "boss" }), "boss");
  assert.equal(al.originDayOf({ agent: "grokbot", sid: "bot-boss" }, today), today);

  // Use fallback title builder (no LLM binary) -> should format as "boss -> ..." and auto-mark DONE!
  al.ask = async (items) => {
    const out = new Map();
    for (const { x } of items) {
      const proj = al.projectOf(x);
      out.set(x.sid, { label: `${proj} -> 跟进简历投递`, proj, slug: "boss-resume", summary: "已发星元启航简历。", matchKey: null, done: false, todos: [], skip: false });
    }
    return out;
  };

  await al.run({ manual: true });
  assert.ok(noteText.includes("DONE 🤖 **boss -> 跟进简历投递**") && noteText.includes("\t- ⏱ 07:00–07:15"), `expected DONE line with bot prefix and clock child, got:\n${noteText}`);
  assert.equal(settings.autoLogState[today]["bot-boss"].status, "done");

  // Later same day (10:15): user chats again with boss -> creates new active DOING block without touching earlier DONE block
  currentMin = 10 * 60 + 15;
  summaryData.list[0].segs = [[7 * 60, 7 * 60 + 15], [10 * 60 + 10, 10 * 60 + 14]];
  meta.get("bot-boss").lastAt = dayStart + (10 * 60 + 14) * 60000;
  meta.get("bot-boss").rounds.push({ n: 2, at: dayStart + (10 * 60 + 10) * 60000, ask: "看看新心文化回复", said: "还没回。" });
  al.ask = async (items) => {
    const out = new Map();
    for (const { x } of items) {
      const proj = al.projectOf(x);
      out.set(x.sid, { label: `${proj} -> 查新心文化回复`, proj, slug: "boss-reply", summary: "还没回。", matchKey: null, done: false, todos: [], skip: false });
    }
    return out;
  };
  await al.run({ manual: true });
  assert.ok(noteText.includes("DONE 🤖 **boss -> 跟进简历投递**"));
  assert.ok(noteText.includes("DOING 🤖 **boss -> 查新心文化回复**") && noteText.includes("\t- ⏱ "), `expected new DOING line, got:\n${noteText}`);
});

}

// --- merged from kimicode-sessions.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { createHash } = await import('node:crypto');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { cleanupDelegatorDir, writeMockNodeBin } = await import('./helpers/mock-cli.mjs');



const {
  discoverKimiCodeSessions,
  parseKimiCodeSession,
  buildKimiCodeConversation,
} = await import("../src/adapters/kimicode-sessions.js");
const { DEFAULTS, deepMerge } = await import("../src/constants.js");
const { Delegator } = await import("../src/delegation/delegation.js");
const { resolveInstalledAgentBinary } = await import("../src/delegation/runners.js");
const { canContinueSession, hasAgentCapability } = await import("../src/agent-registry.js");
const { AgentUsage, USAGE_CACHE_VERSION } = await import("../src/tracking/readers.js");
const { destinations, defaultDestination } = await import("../src/delegation/workflow.js");

test("discoverKimiCodeSessions discovers wire.jsonl + state.json + workspaces.json", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-kimi-"));
  try {
    const base = path.join(tmp, ".kimi-code");
    const sessDir = path.join(base, "sessions", "ws_abc123", "sess-001");
    fs.mkdirSync(path.join(sessDir, "session-meta"), { recursive: true });
    fs.writeFileSync(
      path.join(base, "workspaces.json"),
      JSON.stringify({ version: 1, workspaces: { ws_abc123: { path: "/Users/demo/repo" } } }),
    );
    fs.writeFileSync(
      path.join(sessDir, "session-meta", "state.json"),
      JSON.stringify({ title: "重构登录模块", isCustomTitle: true, model: "kimi-code/k3", createdAt: 1795360000000 }),
    );
    fs.writeFileSync(
      path.join(sessDir, "wire.jsonl"),
      [
        JSON.stringify({ type: "metadata", protocol_version: "1.5", created_at: 1795360000000 }),
        JSON.stringify({ type: "turn.prompt", time: 1795360001, input: [{ type: "text", text: "帮我检查 auth.js" }], origin: { kind: "user" } }),
        JSON.stringify({ type: "step.begin", uuid: "s1", turnId: "t1", step: 1, time: 1795360002 }),
        JSON.stringify({ type: "tool.call", stepUuid: "s1", toolCallId: "tc1", name: "read_file", args: { path: "auth.js" }, time: 1795360003 }),
        JSON.stringify({ type: "content.part", stepUuid: "s1", part: { type: "text", text: "已检查 auth.js，发现一处空指针。" }, time: 1795360004 }),
        JSON.stringify({
          type: "step.end",
          uuid: "s1",
          turnId: "t1",
          step: 1,
          finishReason: "stop",
          time: 1795360005,
          usage: { inputOther: 1200, inputCacheCreation: 300, inputCacheRead: 5000, output: 450 },
        }),
        JSON.stringify({ type: "turn.end", turnId: "t1", time: 1795360006 }),
      ].join("\n") + "\n",
    );

    const { sessions } = discoverKimiCodeSessions({ homeDir: tmp, env: {} });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, "sess-001");
    assert.equal(sessions[0].cwd, "/Users/demo/repo");
    assert.equal(sessions[0].app, "desktop");

    const parsed = parseKimiCodeSession(fs.readFileSync(sessions[0].wirePath, "utf8"), sessions[0].meta, sessions[0]);
    assert.equal(parsed.title, "重构登录模块");
    assert.equal(parsed.hasClientTitle, true);
    assert.equal(parsed.model, "kimi-code/k3");
    assert.equal(parsed.state, "wait");
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].role, "user");
    assert.equal(parsed.entries[0].text, "帮我检查 auth.js");
    assert.equal(parsed.entries[1].role, "assistant");
    assert.equal(parsed.entries[1].text, "已检查 auth.js，发现一处空指针。");
    assert.equal(parsed.usages.length, 1);
    assert.deepEqual(
      { fresh: parsed.usages[0].fresh, cached: parsed.usages[0].cached, out: parsed.usages[0].out },
      { fresh: 1500, cached: 5000, out: 450 },
    );

    const conv = buildKimiCodeConversation(`${sessions[0].wirePath}#sess-001`);
    assert.equal(conv.length, 2);
    assert.match(conv[1].text, /\[tool: read_file\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseKimiCodeSession marks open streaming step as run and ignores New Session title", () => {
  const wire = [
    JSON.stringify({ type: "turn_begin", time: 1795361000, userInput: "写个单元测试" }),
    JSON.stringify({ type: "step.begin", uuid: "s-open", turnId: "t1", step: 1, time: 1795361001 }),
    JSON.stringify({ type: "tool.call", stepUuid: "s-open", toolCallId: "tc2", name: "run_command", args: { cmd: "npm test" }, time: 1795361002 }),
  ].join("\n");

  const parsed = parseKimiCodeSession(wire, { title: "New Session" }, { id: "sess-run" });
  assert.equal(parsed.state, "run");
  assert.equal(parsed.lastStep, "run_command");
  assert.equal(parsed.hasClientTitle, false);
  assert.equal(parsed.title, "写个单元测试");
  assert.equal(parsed.usages.length, 0);
});

test("discoverKimiCodeSessions & parseKimiCodeSession support Desktop v2 (projects.json, state.json, agents/main/wire.jsonl, context.append_loop_event)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-kimi-v2-"));
  try {
    const base = path.join(tmp, ".kimi-code");
    const sessDir = path.join(base, "sessions", "proj_1", "sess-v2-001");
    fs.mkdirSync(path.join(sessDir, "agents", "main"), { recursive: true });
    fs.writeFileSync(
      path.join(base, "projects.json"),
      JSON.stringify({ schema_version: 2, projects: { proj_1: { root: "/Users/demo/project-v2", name: "project-v2" } } }),
    );
    fs.writeFileSync(
      path.join(sessDir, "state.json"),
      JSON.stringify({ id: "sess-v2-001", version: 2, title: "v2 新架构会话", titleKind: "custom", model: "kimi-code/k3", createdAt: 1795580000000 }),
    );
    fs.writeFileSync(
      path.join(sessDir, "agents", "main", "wire.jsonl"),
      [
        JSON.stringify({ type: "metadata", protocol_version: "1.5", created_at: 1795580000000 }),
        JSON.stringify({ type: "turn.prompt", time: 1795580001000, input: [{ type: "text", text: "修复 Kimi Code 追踪" }], origin: { kind: "user" } }),
        JSON.stringify({ type: "context.append_loop_event", time: 1795580002000, event: { type: "step.begin", uuid: "s2", turnId: 1, step: 1 } }),
        JSON.stringify({ type: "context.append_loop_event", time: 1795580003000, event: { type: "tool.call", stepUuid: "s2", toolCallId: "tc-v2", name: "read_file", args: { path: "src/kimicode-sessions.js" } } }),
        JSON.stringify({ type: "context.append_loop_event", time: 1795580004000, event: { type: "content.part", stepUuid: "s2", part: { type: "text", text: "已定位到 agents/main/wire.jsonl 路径变更。" } } }),
        JSON.stringify({ type: "context.append_loop_event", time: 1795580005000, event: { type: "step.end", uuid: "s2", turnId: 1, finishReason: "stop" } }),
        JSON.stringify({ type: "usage.record", time: 1795580005500, model: "kimi-code/k3", usage: { inputOther: 800, inputCacheCreation: 200, inputCacheRead: 3000, output: 120 } }),
        JSON.stringify({ type: "turn.ended", time: 1795580006000, turnId: 1, reason: "completed" }),
      ].join("\n") + "\n",
    );

    const { sessions } = discoverKimiCodeSessions({ homeDir: tmp, env: {} });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].cwd, "/Users/demo/project-v2");
    assert.equal(sessions[0].app, "desktop");
    assert.match(sessions[0].wirePath, /agents[\\/]main[\\/]wire\.jsonl$/);

    const parsed = parseKimiCodeSession(fs.readFileSync(sessions[0].wirePath, "utf8"), sessions[0].meta, sessions[0]);
    assert.equal(parsed.title, "v2 新架构会话");
    assert.equal(parsed.hasClientTitle, true);
    assert.equal(parsed.state, "wait");
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[1].text, "已定位到 agents/main/wire.jsonl 路径变更。");
    assert.equal(parsed.usages.length, 1);
    assert.deepEqual(
      { fresh: parsed.usages[0].fresh, cached: parsed.usages[0].cached, out: parsed.usages[0].out },
      { fresh: 1000, cached: 3000, out: 120 },
    );

    const parsedProfile = parseKimiCodeSession([
      JSON.stringify({ type: "profile.bind", agentId: "main", modelAlias: "kimi-code/kimi-for-coding" }),
      JSON.stringify({ type: "context.append_message", agentId: "main", message: { role: "user", content: [{ type: "text", text: "你好" }], origin: { kind: "user" } }, time: 1795592442087 }),
      JSON.stringify({ type: "context.append_message", agentId: "main", message: { role: "user", content: [{ type: "text", text: "<system-reminder>\ndate\n</system-reminder>" }], origin: { kind: "injection", variant: "date_change" } }, time: 1795592442097 }),
      JSON.stringify({ type: "context.append_loop_event", time: 1795592442100, event: { type: "step.begin", uuid: "s-live-1", turnId: 0, step: 1 } }),
      JSON.stringify({ type: "context.append_loop_event", time: 1795592442500, event: { type: "content.part", stepUuid: "s-live-1", part: { type: "text", text: "pong" } } }),
      JSON.stringify({ type: "usage.record", agentId: "main", model: "kimi-code/kimi-for-coding", usage: { inputOther: 23605, output: 3, inputCacheRead: 3840, inputCacheCreation: 0 }, usageScope: "turn", time: 1795592442530 }),
      JSON.stringify({ type: "context.append_loop_event", time: 1795592442531, event: { type: "step.end", uuid: "s-live-1", messageId: "msg-live-1", turnId: 0, finishReason: "end_turn", usage: { inputOther: 23605, output: 3, inputCacheRead: 3840, inputCacheCreation: 0 } } }),
      JSON.stringify({ type: "turn.ended", agentId: "main", turnId: 0, reason: "completed", time: 1795592442538 }),
    ].join("\n"));
    assert.equal(parsedProfile.model, "kimi-code/kimi-for-coding");
    assert.equal(parsedProfile.entries.length, 2);
    assert.equal(parsedProfile.entries[1].text, "pong");
    assert.equal(parsedProfile.usages.length, 1);
    assert.deepEqual(
      { id: parsedProfile.usages[0].id, fresh: parsedProfile.usages[0].fresh, cached: parsedProfile.usages[0].cached, out: parsedProfile.usages[0].out },
      { id: "msg-live-1", fresh: 23605, cached: 3840, out: 3 },
    );
    assert.equal(parsedProfile.state, "wait");

    const conv = buildKimiCodeConversation(`${sessions[0].wirePath}#sess-v2-001`);
    assert.equal(conv.length, 2);
    assert.match(conv[1].text, /已定位到 agents\/main\/wire\.jsonl 路径变更/);
    assert.match(conv[1].text, /\[tool: read_file\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("discoverKimiCodeSessions & parseKimiCodeSession support Kimi CLI (~/.kimi/kimi.json + message envelope)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-kimi-cli-"));
  try {
    const cliBase = path.join(tmp, ".kimi");
    const workDir = "/Users/demo/cli-repo";
    const wsHash = createHash("md5").update(workDir).digest("hex");
    const sessDir = path.join(cliBase, "sessions", wsHash, "cli-sess-001");
    fs.mkdirSync(sessDir, { recursive: true });
    fs.writeFileSync(path.join(cliBase, "kimi.json"), JSON.stringify({ work_dirs: [{ path: workDir }] }));
    fs.writeFileSync(
      path.join(sessDir, "wire.jsonl"),
      [
        JSON.stringify({ timestamp: 1795581000, message: { type: "TurnBegin", payload: { user_input: "检查 CLI 日志" } } }),
        JSON.stringify({ timestamp: 1795581001, message: { type: "StepBegin", payload: { n: 1 } } }),
        JSON.stringify({ timestamp: 1795581002, message: { type: "ToolCall", payload: { type: "function", id: "tc1", function: { name: "Shell", arguments: "{\"command\":\"ls\"}" } } } }),
        JSON.stringify({ timestamp: 1795581003, message: { type: "ContentPart", payload: { type: "text", text: "CLI 日志解析正常。" } } }),
        JSON.stringify({ timestamp: 1795581004, message: { type: "StatusUpdate", payload: { message_id: "m1", token_usage: { input_other: 400, input_cache_creation: 50, input_cache_read: 1000, output: 80 } } } }),
        JSON.stringify({ timestamp: 1795581005, message: { type: "TurnEnd", payload: {} } }),
      ].join("\n") + "\n",
    );

    const { sessions } = discoverKimiCodeSessions({ homeDir: tmp, env: {} });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].app, "cli");
    assert.equal(sessions[0].cwd, workDir);

    const parsed = parseKimiCodeSession(fs.readFileSync(sessions[0].wirePath, "utf8"), sessions[0].meta, sessions[0]);
    assert.equal(parsed.state, "wait");
    assert.equal(parsed.title, "检查 CLI 日志");
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[1].text, "CLI 日志解析正常。");
    assert.equal(parsed.entries[1].tools[0].name, "Shell");
    assert.equal(parsed.usages.length, 1);
    assert.deepEqual(
      { fresh: parsed.usages[0].fresh, cached: parsed.usages[0].cached, out: parsed.usages[0].out },
      { fresh: 450, cached: 1000, out: 80 },
    );
    assert.ok(USAGE_CACHE_VERSION >= 23);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Kimi Code delegates via `kimi acp`, supports follow-up, and falls back to desktop handoff when CLI is missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-kimi-acp-"));
  const argsFile = path.join(dir, "args.json");
  const mockKimi = writeMockNodeBin(dir, "kimi", `
    const fs = require("fs");
    const readline = require("readline");
    fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === "session/new" || msg.method === "session/load") {
        send({ jsonrpc: "2.0", id: msg.id, result: {
          sessionId: msg.params.sessionId || "kimi-acp-1",
          configOptions: [{ id: "thinking", category: "thought_level", type: "select", currentValue: "max", options: [{ value: "low" }, { value: "high" }, { value: "max" }] }],
        } });
      } else if (msg.method === "session/set_config_option") {
        send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
      } else if (msg.method === "session/prompt") {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Kimi ACP OK" } } } });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
      }
    });
    rl.on("close", () => process.exit(0));
  `);

  const makeDelegator = (pathVal) => {
    const settings = deepMerge(DEFAULTS, {
      delegate: { kimicode: { path: pathVal } },
      dispatchSnapshot: false,
      autoWriteResult: false,
    });
    settings.delegate.writeLink = false;
    settings.delegate.confirmFirst = false;
    const noteText = "- TODO Test Kimi Code delegation\n";
    const file = { path: "2026_11_25.md", basename: "2026_11_25" };
    const plugin = {
      settings,
      jobs: {},
      vaultPath: dir,
      app: {
        vault: {
          adapter: { basePath: dir },
          getAbstractFileByPath: (p) => (p === file.path ? file : null),
          read: async () => noteText,
          process: async () => {},
        },
        workspace: { getActiveViewOfType: () => null },
      },
      readNote: async () => noteText,
      saveJobs: () => {},
      saveJobsSoon: () => {},
      saveSettings: () => {},
      refreshUI: () => {},
      notice: () => {},
      usage: { meta: new Map() },
      modelById: () => null,
      modelsFor: () => [],
    };
    return { d: new Delegator(plugin), file };
  };

  let delegator;
  let fallbackDelegator;
  try {
    assert.equal(hasAgentCapability("kimicode", "delegate"), true);
    assert.equal(hasAgentCapability("kimicode", "acp"), true);
    assert.deepEqual(destinations("kimicode").map((x) => x.id), ["background", "desktop"]);
    assert.equal(defaultDestination({ settings: { delegate: { kimicode: { path: mockKimi } } } }, "kimicode"), "background");
    assert.equal(defaultDestination({ settings: { delegate: { kimicode: { path: mockKimi + "-missing" } } } }, "kimicode"), "desktop", "without the CLI the dialog preselects the handoff it will do");
    assert.equal(resolveInstalledAgentBinary("kimicode", mockKimi), mockKimi);

    const { d, file } = makeDelegator(mockKimi);
    delegator = d;
    const job = await d.delegate({ agent: "kimicode", file, line: 0, lineText: "- TODO Test Kimi Code delegation" });
    for (let i = 0; i < 100 && !["done", "error"].includes(job.state); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(job.state, "done", job.error || "");
    assert.equal(job.transport, "acp");
    assert.equal(job.sessionId, "kimi-acp-1");
    assert.equal(job.result, "Kimi ACP OK");
    assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, "utf8")), ["acp"]);
    assert.equal(canContinueSession({ agent: "kimicode", sid: "kimi-acp-1", transport: "acp" }), true);
    assert.equal(canContinueSession({ agent: "kimicode", sid: "kimi-desk-1" }), false);

    const next = await d.continueSession({ agent: "kimicode", sid: job.sessionId, transport: "acp" }, "追问一次");
    for (let i = 0; i < 100 && !["done", "error"].includes(next.state); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(next.state, "done", next.error || "");
    assert.equal(next.conversation.length, 4);

    // Unsupported effort (`medium`) should fail fast locally against server-advertised thinking options
    const badEff = await d.delegate({ agent: "kimicode", file, line: 0, effort: "medium", newSession: true, lineText: "- TODO Test Kimi Code delegation" });
    for (let i = 0; i < 100 && !["done", "error"].includes(badEff.state); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(badEff.state, "error");
    assert.match(badEff.error, /不支持推理强度/);

    // Fallback to desktop handoff when CLI binary does not exist
    const missingBin = path.join(dir, "nonexistent-kimi");
    const fb = makeDelegator(missingBin);
    fallbackDelegator = fb.d;
    let copied = "";
    let opened = "";
    fb.d.copyText = (txt) => { copied = txt; return true; };
    fb.d.openAgentApp = async (agent) => { opened = agent; return true; };
    const fbJob = await fb.d.delegate({ agent: "kimicode", file, line: 0, lineText: "- TODO Test Kimi Code delegation" });
    assert.equal(fbJob.handoff, true);
    assert.equal(fbJob.state, "starting");
    assert.equal(opened, "kimicode");
    assert.match(copied, /Test Kimi Code delegation/);
  } finally {
    clearTimeout(fallbackDelegator?._saveT);
    cleanupDelegatorDir(delegator, dir);
  }
});

}

// --- merged from minimax-sessions.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync } = await import('node:child_process');

const { AGENTS, AGENT_ORDER, DEFAULTS } = await import('../src/constants.js');
const { acpAgents,
  acpAutoApproveAgents,
  delegateAgents,
  cliHandoffAgents,
  usesDeckSessionLink,
  getAgentCapability } = await import('../src/agent-registry.js');
const { acpSpawnArgs, findAgentBinary, AcpRunner } = await import('../src/delegation/runners.js');
const { desktopSessions, desktopMessages } = await import('../src/tracking/desktop-sessions.js');
const { resolveSqliteBinary } = await import('../src/infra/sqlite.js');
const { writeMockNodeBin, rmDirSafe } = await import('./helpers/mock-cli.mjs');
const { AgentUsage, USAGE_CACHE_VERSION } = await import('../src/tracking/readers.js');
const { readConversation } = await import('../src/delegation/conversation.js');
const { detectInstalledHarnesses } = await import('../src/delegation/harness-detect.js');
const { destinations, defaultDestination, canOpenClient } = await import('../src/delegation/workflow.js');
const { isCliSession, AGENT_APPS } = await import('../src/delegation/delegation.js');
const J = await import('../src/journal/index.js');

function createMinimaxFixtureDb(dbPath, nowMs) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sql = `
CREATE TABLE local_runtime_projects (
  project_id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_kind TEXT NOT NULL,
  workspace_dir TEXT,
  display_name TEXT
);
CREATE TABLE local_runtime_sessions (
  session_id TEXT PRIMARY KEY,
  record_json TEXT NOT NULL DEFAULT '{}',
  updated_at_ms INTEGER NOT NULL,
  agent_name TEXT,
  runtime TEXT,
  session_type TEXT,
  status TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'visible',
  session_kind TEXT NOT NULL DEFAULT 'conversation',
  parent_session_id TEXT,
  workspace_dir TEXT,
  project_workspace_dir TEXT,
  title TEXT,
  created_at_ms INTEGER,
  error_message TEXT,
  project_id INTEGER
);
CREATE TABLE local_runtime_messages (
  session_id TEXT PRIMARY KEY,
  display_messages_json TEXT NOT NULL,
  pi_history_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE local_runtime_message_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  msg_id TEXT NOT NULL,
  role TEXT,
  turn_id TEXT,
  created_at_ms INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  UNIQUE(session_id, msg_id)
);
CREATE TABLE local_runtime_token_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  agent_name TEXT NOT NULL DEFAULT 'mavis',
  framework_type TEXT NOT NULL DEFAULT 'pi',
  turn_id TEXT,
  model TEXT,
  ts INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd REAL,
  raw TEXT
);

INSERT INTO local_runtime_projects (project_id, project_kind, workspace_dir, display_name)
VALUES (1, 'workspace', '/tmp/proj-minimax', 'proj-minimax');

-- 1. Active desktop session using v2 message_rows + per-turn token usage
INSERT INTO local_runtime_sessions (
  session_id, updated_at_ms, runtime, session_type, status, archived, visibility,
  workspace_dir, project_workspace_dir, title, created_at_ms, project_id
) VALUES (
  'ses_mm_1', ${nowMs - 1000}, 'desktop', 'chat', 'idle', 0, 'visible',
  '', '', '修复登录跳转', ${nowMs - 60000}, 1
);

INSERT INTO local_runtime_message_rows (session_id, msg_id, role, turn_id, created_at_ms, data_json) VALUES
  ('ses_mm_1', 'm1', 'user', 'turn-1', ${nowMs - 50000}, '{"msg_id":"m1","role":"user","turn_id":"turn-1","msg_content":"帮我排查登录跳转循环","timestamp":${nowMs - 50000}}'),
  ('ses_mm_1', 'm2', 'assistant', 'turn-1', ${nowMs - 40000}, '{"msg_id":"m2","role":"assistant","turn_id":"turn-1","msg_content":"先看路由配置","tool_calls":[{"name":"read_file"}],"finish_reason":"tool_calls","timestamp":${nowMs - 40000}}'),
  ('ses_mm_1', 'm3', 'assistant', 'turn-1', ${nowMs - 30000}, '{"msg_id":"m3","role":"assistant","turn_id":"turn-1","msg_content":"已经修复 redirect 循环并通过单测。","finish_reason":"stop","timestamp":${nowMs - 30000}}');

INSERT INTO local_runtime_token_usage (session_id, turn_id, model, ts, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) VALUES
  ('ses_mm_1', 'turn-1', 'MiniMax-M3', ${nowMs - 40000}, 1000, 120, 500, 200),
  ('ses_mm_1', 'turn-1', 'MiniMax-M3', ${nowMs - 30000}, 400, 80, 900, 50);

-- 2. Legacy session using local_runtime_messages.display_messages_json + parent + archived + cli runtime
INSERT INTO local_runtime_sessions (
  session_id, updated_at_ms, runtime, session_type, status, archived, visibility,
  parent_session_id, workspace_dir, title, created_at_ms
) VALUES (
  'ses_mm_legacy', ${nowMs - 5000}, 'cli', 'interactive', 'idle', 1, 'visible',
  'ses_mm_1', '/tmp/proj-minimax', 'CLI 子会话', ${nowMs - 20000}
);

INSERT INTO local_runtime_messages (session_id, display_messages_json) VALUES (
  'ses_mm_legacy',
  '[{"msg_id":"lm1","role":"user","msg_content":"跑一下构建","timestamp":${nowMs - 15000}},{"msg_id":"lm2","role":"assistant","msg_content":"构建通过","finish_reason":"stop","timestamp":${nowMs - 10000}}]'
);

-- 3. Hidden internal session must be skipped
INSERT INTO local_runtime_sessions (
  session_id, updated_at_ms, runtime, status, archived, visibility, workspace_dir, title, created_at_ms
) VALUES (
  'ses_mm_hidden', ${nowMs - 500}, 'desktop', 'idle', 0, 'hidden', '/tmp/proj-minimax', 'Hidden internal', ${nowMs - 1000}
);
`;
  execFileSync(resolveSqliteBinary(), [dbPath, sql], { stdio: "pipe" });
}

test("MiniMax Code registration, capabilities, workflow and link helpers", () => {
  assert.ok(AGENT_ORDER.includes("minimax"));
  assert.equal(AGENTS.minimax.name, "MiniMax Code");
  assert.equal(DEFAULTS.agents.minimax, true);
  assert.equal(DEFAULTS.delegate.minimax.model, "minimax-default");

  assert.ok(acpAgents().includes("minimax"));
  assert.ok(acpAutoApproveAgents().includes("minimax"));
  assert.ok(delegateAgents().includes("minimax"));
  assert.ok(cliHandoffAgents().includes("minimax"));
  assert.equal(usesDeckSessionLink("minimax"), true);
  assert.equal(getAgentCapability("minimax").autoOpenDesktopOnDone, true);
  assert.deepEqual(acpSpawnArgs("minimax", "/Users/test/.minimax-code/bin/mcode", ""), ["acp"]);

  assert.deepEqual(destinations("minimax").map((d) => d.id), ["desktop", "background", "terminal"]);
  assert.equal(defaultDestination({}, "minimax"), "background");
  assert.equal(canOpenClient({ agent: "minimax", app: "desktop" }), true);
  assert.equal(isCliSession("minimax", "cli"), true);
  assert.equal(isCliSession("minimax", "desktop"), false);
  assert.equal(AGENT_APPS.minimax.bundle, "com.minimax.agent.cn");

  const line = J.linkLine("  ", "minimax", "修复登录跳转", "ses_mm_1");
  assert.deepEqual(J.parseLink(line), { agent: "minimax", sid: "ses_mm_1", title: "修复登录跳转" });
});

test("MiniMax Code SQLite reader parses v2 rows, legacy messages, per-turn tokens, project cwd and hides internal sessions", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-minimax-db-"));
  const dbPath = path.join(dir, "v2", "sqlite", "runtime-state.sqlite");
  const nowMs = Date.now();
  createMinimaxFixtureDb(dbPath, nowMs);

  try {
    const sessions = await desktopSessions(dbPath, "minimax", 0);
    assert.equal(sessions.length, 2, "hidden session must be excluded");

    const s1 = sessions.find((s) => s.sid === "ses_mm_1");
    assert.ok(s1);
    assert.equal(s1.title, "修复登录跳转");
    assert.equal(s1.cwd, "/tmp/proj-minimax");
    assert.equal(s1.model, "MiniMax-M3");
    assert.equal(s1.app, "desktop");
    assert.equal(s1.archived, false);
    assert.equal(s1.out, 200);
    assert.equal(s1.fresh, 1650); // (1000+200) + (400+50)
    assert.equal(s1.cached, 1400); // 500 + 900

    const sLegacy = sessions.find((s) => s.sid === "ses_mm_legacy");
    assert.ok(sLegacy);
    assert.equal(sLegacy.archived, true);
    assert.equal(sLegacy.parentSid, "ses_mm_1");
    assert.equal(sLegacy.app, "cli");

    const msgs1 = await desktopMessages(dbPath, "minimax", "ses_mm_1");
    assert.equal(msgs1.length, 3);
    assert.equal(msgs1[0].role, "user");
    assert.equal(msgs1[0].text, "帮我排查登录跳转循环");
    assert.equal(msgs1[1].role, "assistant");
    assert.equal(msgs1[1].state, "run");
    assert.equal(msgs1[1].step, "read_file");
    assert.equal(msgs1[1].out, 0, "turn token usage attaches once to last assistant message in turn");
    assert.equal(msgs1[2].role, "assistant");
    assert.equal(msgs1[2].state, "wait");
    assert.equal(msgs1[2].model, "MiniMax-M3");
    assert.equal(msgs1[2].out, 200);
    assert.equal(msgs1[2].fresh, 1650);
    assert.equal(msgs1[2].cached, 1400);

    const msgsLegacy = await desktopMessages(dbPath, "minimax", "ses_mm_legacy");
    assert.equal(msgsLegacy.length, 2);
    assert.equal(msgsLegacy[0].text, "跑一下构建");
    assert.equal(msgsLegacy[1].text, "构建通过");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("AgentUsage end-to-end scan and readConversation with MINIMAX_DATA_DIR", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-minimax-usage-"));
  const dbPath = path.join(dir, "v2", "sqlite", "runtime-state.sqlite");
  const nowMs = Date.now();
  createMinimaxFixtureDb(dbPath, nowMs);

  const prevEnv = process.env.MINIMAX_DATA_DIR;
  process.env.MINIMAX_DATA_DIR = dir;
  try {
    assert.ok(USAGE_CACHE_VERSION >= 16);
    const usage = new AgentUsage({
      agents: { minimax: true },
      primaryAgents: ["minimax"],
    });
    await usage.readDesktopDatabases({ floor: 0, onlyAgent: "minimax", strictSince: false, touched: new Set() });

    const meta = usage.meta.get("ses_mm_1");
    assert.ok(meta, "ses_mm_1 should be indexed");
    assert.equal(meta.agent, "minimax");
    assert.equal(meta.title, "修复登录跳转");
    assert.equal(meta.model, "MiniMax-M3");
    assert.equal(meta.out, 200);
    assert.equal(meta.fresh, 1650);
    assert.equal(meta.cached, 1400);
    assert.equal(meta.turns, 1);

    assert.equal(usage.archived.has("ses_mm_legacy"), true);

    const conv = await readConversation({ usage, jobs: {} }, { agent: "minimax", sid: "ses_mm_1" });
    assert.ok(conv.length >= 2);
    assert.equal(conv[0].role, "user");
    assert.equal(conv[0].text, "帮我排查登录跳转循环");
    assert.match(conv[conv.length - 1].text, /已经修复 redirect 循环/);
  } finally {
    if (prevEnv === undefined) delete process.env.MINIMAX_DATA_DIR;
    else process.env.MINIMAX_DATA_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("detectInstalledHarnesses detects MiniMax Code via app, mcode CLI, or ~/.minimax", () => {
  const fakeHome = "/tmp/fake-home-mm";
  const byApp = detectInstalledHarnesses({
    homeDir: fakeHome,
    platform: "darwin",
    env: { PATH: "" },
    appDirs: ["/Applications"],
    pathEntries: [],
    exists: (p) => p === path.join("/Applications", "MiniMax Code.app"),
    isFile: () => false,
  });
  assert.equal(byApp.detected.minimax, true);
  assert.deepEqual(byApp.details.minimax.via, ["app"]);

  const byCli = detectInstalledHarnesses({
    homeDir: fakeHome,
    platform: "darwin",
    env: { PATH: "" },
    appDirs: ["/Applications"],
    pathEntries: [],
    exists: () => false,
    isFile: (p) => p === path.join(fakeHome, ".minimax-code", "bin", "mcode"),
  });
  assert.equal(byCli.detected.minimax, true);
  assert.deepEqual(byCli.details.minimax.via, ["cli"]);

  const byData = detectInstalledHarnesses({
    homeDir: fakeHome,
    platform: "darwin",
    env: { PATH: "" },
    appDirs: ["/Applications"],
    pathEntries: [],
    exists: (p) => p === path.join(fakeHome, ".minimax"),
    isFile: () => false,
  });
  assert.equal(byData.detected.minimax, true);
  assert.deepEqual(byData.details.minimax.via, ["data"]);

  assert.equal(findAgentBinary("minimax", "/custom/mcode"), "/custom/mcode");
});

test("AcpRunner delegates to MiniMax Code via mcode acp and handles default model without overriding", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-minimax-acp-"));
  const log = path.join(dir, "rpc.jsonl");
  const mockBin = writeMockNodeBin(dir, "mcode", `
const fs = require("fs");
const rl = require("readline").createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), m }) + "\\n");
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1 } });
  if (m.method === "session/new") return send({ id: m.id, result: { sessionId: "ses_mm_acp_1", models: { availableModels: [{ modelId: "MiniMax-M3", name: "M3" }] } } });
  if (m.method === "session/prompt") {
    send({ method: "session/update", params: { sessionId: "ses_mm_acp_1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "MINIMAX_ACP_OK" } } } });
    return send({ id: m.id, result: { stopReason: "end_turn" } });
  }
});
rl.on("close", () => process.exit(0));
`);

  let doneJob = null;
  const delegator = {
    settings: { delegate: { minimax: { path: mockBin, model: "minimax-default", effort: "", autoApprove: true } } },
    vaultPath: dir,
    saveJobs() {},
    saveJobsSoon() {},
    refreshUI() {},
    onSession() {},
    notify() {},
    onDone(j) { doneJob = j; },
    onError(j) { throw new Error(j.error); },
  };
  const job = { id: "j-mm-1", agent: "minimax", name: "MiniMax ACP Task", state: "starting" };
  const runner = new AcpRunner(delegator, job);
  try {
    await runner.start({ cwd: dir, prompt: "Ping MiniMax", model: "minimax-default", effort: "" });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(doneJob, "MiniMax AcpRunner completed cleanly");
    assert.equal(doneJob.sessionId, "ses_mm_acp_1");
    assert.equal(doneJob.result, "MINIMAX_ACP_OK");
    const rpc = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(rpc[0].argv, ["acp"], "mcode receives acp subcommand");
    assert.equal(rpc.some((x) => x.m.method === "session/set_model"), false, "minimax-default does not override server model");
  } finally {
    runner.cancel?.();
    rmDirSafe(dir);
  }
});

}

// --- merged from trae-sessions.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync } = await import('node:child_process');
const { test } = await import('node:test');
const { writeMockNodeBin } = await import('./helpers/mock-cli.mjs');



const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-trae-test-"));
const origHome = process.env.HOME;
process.env.HOME = tmpRoot;
const origUserProfile = process.env.USERPROFILE;
const origAppData = process.env.APPDATA;
if (process.platform === "win32") {
  process.env.USERPROFILE = tmpRoot;
  delete process.env.APPDATA;
}

const TS = await import("../src/adapters/trae-sessions.js");
const { AgentUsage, USAGE_CACHE_VERSION } = await import("../src/tracking/readers.js");
const { conversationMessages, conversationMarkdown, readConversation } = await import("../src/delegation/conversation.js");
const { extractToolCallsFromJsonl } = await import("../src/plugin/security-audit.js");
const J = await import("../src/journal/index.js");
const { AGENTS, DEFAULTS, deepMerge } = await import("../src/constants.js");
const { canDelegateDrop, canContinueSession, hasAgentCapability } = await import("../src/agent-registry.js");
const { Delegator } = await import("../src/delegation/delegation.js");
const { resolveInstalledAgentBinary } = await import("../src/delegation/runners.js");
const { destinations, defaultDestination } = await import("../src/delegation/workflow.js");
const { detectInstalledHarnesses, HARNESS_DETECTION_VERSION } = await import("../src/delegation/harness-detect.js");

function runHook(scriptPath, event, payload, homeDir) {
  const out = execFileSync(process.execPath, [scriptPath, event], {
    input: JSON.stringify(payload),
    env: { ...process.env, HOME: homeDir, ...(process.platform === "win32" ? { USERPROFILE: homeDir } : {}) },
    encoding: "utf8",
  });
  return JSON.parse(out.trim());
}

test("trae constants, capabilities, cache version, and harness detection version are wired", () => {
  assert.ok(!AGENTS.trae.trackingOnly);
  assert.equal(AGENTS.trae.desktopOnly, false);
  assert.equal(DEFAULTS.agents.trae, true);
  assert.equal(DEFAULTS.autoLogAgents.trae, true);
  assert.equal(DEFAULTS.delegate.trae.model, "trae-default");
  assert.equal(hasAgentCapability("trae", "delegate"), true);
  assert.equal(hasAgentCapability("trae", "acp"), true);
  assert.equal(hasAgentCapability("trae", "handoffFallback"), true);
  assert.equal(canDelegateDrop("trae"), true);
  assert.deepEqual(destinations("trae").map((d) => d.id), ["background", "desktop"]);
  assert.equal(defaultDestination({ settings: { delegate: { trae: { path: "/nonexistent/trae-cli" } } } }, "trae"), "desktop", "no CLI: preselect the desktop handoff");
  assert.ok(USAGE_CACHE_VERSION >= 25);
  assert.ok(HARNESS_DETECTION_VERSION >= 5);
});

test("traeHooksStatus, installTraeHooks and uninstallTraeHooks merge and clean safely across .trae-cn and .trae", () => {
  const homeDir = path.join(tmpRoot, "hooks-home");
  fs.mkdirSync(path.join(homeDir, ".trae-cn"), { recursive: true });
  fs.mkdirSync(path.join(homeDir, ".trae"), { recursive: true });
  const cnHooks = path.join(homeDir, ".trae-cn", "hooks.json");
  const intlHooks = path.join(homeDir, ".trae", "hooks.json");
  const userGroup = { hooks: [{ type: "command", command: "/usr/local/bin/user-trae-stop" }] };
  fs.writeFileSync(cnHooks, JSON.stringify({ version: 1, hooks: { Stop: [userGroup] } }, null, 2));

  let status = TS.traeHooksStatus({ homeDir });
  assert.equal(status.installed, false);
  assert.equal(status.outdated, false);

  const installed = TS.installTraeHooks({ homeDir, nodePath: process.execPath });
  assert.ok(fs.existsSync(installed.scriptPath));
  assert.ok(fs.existsSync(installed.eventsDir));
  assert.equal(installed.hooksPaths.length, 2);

  status = TS.traeHooksStatus({ homeDir });
  assert.equal(status.installed, true);
  assert.equal(status.outdated, false);
  assert.equal(status.matchedEvents, TS.TRAE_HOOK_EVENTS.length);

  for (const hp of [cnHooks, intlHooks]) {
    const parsed = JSON.parse(fs.readFileSync(hp, "utf8"));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.hooks.PreToolUse.at(-1).matcher, ".*");
    assert.equal(parsed.hooks.PostToolUse.at(-1).matcher, ".*");
    assert.equal(parsed.hooks.UserPromptSubmit.at(-1).matcher, undefined);
  }
  const parsedCn = JSON.parse(fs.readFileSync(cnHooks, "utf8"));
  assert.equal(parsedCn.hooks.Stop.length, 2);
  assert.deepEqual(parsedCn.hooks.Stop[0], userGroup);

  // Re-installing updates in place without duplicating Agent Deck entries.
  TS.installTraeHooks({ homeDir, nodePath: process.execPath });
  assert.equal(JSON.parse(fs.readFileSync(cnHooks, "utf8")).hooks.Stop.length, 2);

  // Invalid legacy glob matcher "*" triggers outdated flag and gets upgraded to ".*".
  const badMatcherCfg = JSON.parse(fs.readFileSync(cnHooks, "utf8"));
  badMatcherCfg.hooks.PreToolUse.at(-1).matcher = "*";
  fs.writeFileSync(cnHooks, JSON.stringify(badMatcherCfg, null, 2));
  assert.equal(TS.traeHooksStatus({ homeDir }).outdated, true);
  TS.installTraeHooks({ homeDir, nodePath: process.execPath });
  assert.equal(JSON.parse(fs.readFileSync(cnHooks, "utf8")).hooks.PreToolUse.at(-1).matcher, ".*");
  assert.equal(TS.traeHooksStatus({ homeDir }).outdated, false);

  // Outdated script banner triggers outdated flag.
  fs.writeFileSync(installed.scriptPath, `// ${TS.TRAE_HOOK_MARKER} v0\n`);
  assert.equal(TS.traeHooksStatus({ homeDir }).outdated, true);

  TS.uninstallTraeHooks({ homeDir });
  status = TS.traeHooksStatus({ homeDir });
  assert.equal(status.installed, false);
  assert.equal(status.matchedEvents, 0);
  const afterUninstall = JSON.parse(fs.readFileSync(cnHooks, "utf8"));
  assert.deepEqual(afterUninstall.hooks.Stop, [userGroup]);
  assert.equal(afterUninstall.hooks.PreToolUse, undefined);
});

test("trae-hook.mjs writes events, truncates huge tool output, and returns {} passively", () => {
  const homeDir = path.join(tmpRoot, "exec-home");
  const { scriptPath } = TS.installTraeHooks({ homeDir, nodePath: process.execPath });
  const sid = "trae-sess-1";

  assert.deepEqual(
    runHook(scriptPath, "SessionStart", { hook_event_name: "SessionStart", session_id: sid, cwd: "/tmp/proj", display_model_name: "Doubao-Seed-1.6" }, homeDir),
    {},
  );
  assert.deepEqual(
    runHook(scriptPath, "UserPromptSubmit", { hook_event_name: "UserPromptSubmit", session_id: sid, prompt: "Inspect Trae hooks" }, homeDir),
    {},
  );
  const hugeOut = "z".repeat(70000);
  assert.deepEqual(
    runHook(scriptPath, "PostToolUse", {
      hook_event_name: "PostToolUse",
      session_id: sid,
      tool_name: "RunCommand",
      tool_use_id: "call-trae-huge",
      tool_input: { command: "ls" },
      tool_response: hugeOut,
      tool_success: true,
      duration_ms: 88,
    }, homeDir),
    {},
  );
  assert.deepEqual(
    runHook(scriptPath, "Stop", {
      hook_event_name: "Stop",
      session_id: sid,
      last_assistant_message: "Trae hooks checked.",
      loop_count: 1,
    }, homeDir),
    {},
  );

  const evFile = path.join(TS.traeEventsDir(homeDir), `${sid}.jsonl`);
  const lines = fs.readFileSync(evFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  const toolEv = lines.find((l) => l.callId === "call-trae-huge");
  assert.equal(toolEv.outputTruncated, true);
  assert.equal(toolEv.outputLength, 70000);
  assert.ok(toolEv.output.length < 70000);
  assert.equal(toolEv.toolSuccess, true);
  assert.equal(toolEv.durationMs, 88);
  assert.equal(lines[3].text, "Trae hooks checked.");
});

test("AgentUsage incrementally tracks Trae lifecycle, subagents, missing tokens, cache round-trip, conversation & audit", async () => {
  const sid = "trae-main-1";
  const subSid = "trae-sub-1";
  const evDir = TS.traeEventsDir(tmpRoot);
  fs.mkdirSync(evDir, { recursive: true });
  const evFile = path.join(evDir, `${sid}.jsonl`);
  const subFile = path.join(evDir, `${subSid}.jsonl`);
  const now = Date.now() - 4000;

  fs.writeFileSync(evFile, [
    { event: "SessionStart", sid, at: now, cwd: "/tmp/trae-app", model: "Claude-Sonnet", title: "Trae Main" },
    { event: "UserPromptSubmit", sid, at: now + 50, prompt: "Add Trae tracking" },
    { event: "PreToolUse", sid, callId: "t1", at: now + 100, tool: "RunCommand", input: { command: "npm test" } },
    { event: "PostToolUse", sid, callId: "t1", at: now + 200, tool: "RunCommand", output: "ok", toolSuccess: true, durationMs: 100 },
    { event: "PreToolUse", sid, callId: "t2", at: now + 250, tool: "ReadFile", input: { path: "src/main.js" } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");

  fs.writeFileSync(subFile, [
    { event: "SessionStart", sid: subSid, parentSid: sid, isSubagent: true, at: now + 120, cwd: "/tmp/trae-app" },
    { event: "UserPromptSubmit", sid: subSid, parentSid: sid, isSubagent: true, at: now + 130, prompt: "Subtask" },
    { event: "Stop", sid: subSid, parentSid: sid, isSubagent: true, at: now + 190, text: "Sub done" },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");

  const usage = new AgentUsage({ cfg: { dayCutoff: 4 }, settings: { agents: { trae: true } } });
  await usage.scan({ since: 0 });

  let meta = usage.meta.get(sid);
  assert.ok(meta);
  assert.equal(meta.agent, "trae");
  assert.equal(meta.state, "run");
  assert.equal(meta.title, "Trae Main");
  assert.equal(meta.cwd, "/tmp/trae-app");
  assert.equal(meta.model, "Claude-Sonnet");
  assert.equal(meta.out, 0, "missing tokens must stay 0");
  assert.equal(usage.isSubagentSession(subSid), true);
  assert.equal(usage.isSubagentSession(sid), false);

  // Append Stop with real tokens + PreCompact later (must not bump lastAt).
  const stopAt = now + 400;
  fs.appendFileSync(evFile, [
    { event: "Stop", sid, at: stopAt, text: "Tracking added.", status: "completed", inTok: 120, outTok: 45, cacheRead: 30, cacheWrite: 15 },
    { event: "PreCompact", sid, at: stopAt + 5000, trigger: "auto" },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");

  await usage.scan({ since: 0 });
  meta = usage.meta.get(sid);
  assert.equal(meta.state, "wait");
  assert.equal(meta.out, 45);
  assert.equal(meta.fresh, 135);
  assert.equal(meta.cached, 30);
  assert.equal(meta.lastAt, stopAt, "PreCompact must not advance lastAt past Stop");

  // Save/load cache preserves totals without double counting.
  const cachePath = path.join(tmpRoot, "trae-usage-cache.json.gz");
  await usage.saveCache(cachePath);
  const usage2 = new AgentUsage({ cfg: { dayCutoff: 4 }, settings: { agents: { trae: true } } });
  assert.equal(await usage2.loadCache(cachePath), true);
  await usage2.scan({ since: 0 });
  const meta2 = usage2.meta.get(sid);
  assert.equal(meta2.out, 45);
  assert.equal(meta2.fresh, 135);
  assert.equal(meta2.turns, 1);

  // Conversation builder + readConversation + security audit tool extraction
  const msgs = conversationMessages("trae", fs.readFileSync(evFile, "utf8"));
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, "user");
  assert.equal(msgs[1].role, "assistant");
  assert.equal(msgs[1].tools.length, 2);
  assert.equal(msgs[1].tools[0].status, "success");
  assert.equal(msgs[1].tools[1].missingResult, true);

  const md = conversationMarkdown({ agent: "trae", sid, title: "Trae Main" }, msgs);
  assert.ok(md.includes("### 工具时间线"));

  const readMsgs = await readConversation({ jobs: {}, usage }, { agent: "trae", sid });
  assert.equal(readMsgs.length, 2);

  const auditCalls = extractToolCallsFromJsonl("trae", fs.readFileSync(evFile, "utf8"));
  assert.equal(auditCalls.length, 2);
  assert.equal(auditCalls[0].title, "RunCommand");
  assert.equal(auditCalls[0].rawInput.command, "npm test");
  assert.ok(auditCalls[0].at > 0);
});

test("isTraeRunning detects Trae CN / Trae across platforms without false positives on helpers", async () => {
  const fakeExec = (out, err = null) => (_cmd, _args, _opts, cb) => cb(err, out);
  assert.equal(
    await TS.isTraeRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Trae CN.app/Contents/Frameworks/Trae CN Helper (Renderer).app/Contents/MacOS/Trae CN Helper (Renderer)\n"),
    }),
    false,
  );
  assert.equal(
    await TS.isTraeRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Trae CN.app/Contents/MacOS/Electron\n"),
    }),
    true,
  );
  assert.equal(
    await TS.isTraeRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Trae.app/Contents/MacOS/Electron\n"),
    }),
    true,
  );
  assert.equal(await TS.isTraeRunning({ platform: "win32", exec: fakeExec('"Trae CN.exe","1234","Console","1","120,000 K"\r\n') }), true);
  assert.equal(await TS.isTraeRunning({ platform: "linux", exec: fakeExec("/usr/bin/trae-cn\n") }), true);
});

test("harness detection detects Trae via app/data without counting plugin trae-events dir", () => {
  const fakeHome = path.join(tmpRoot, "detect-home");
  fs.mkdirSync(path.join(fakeHome, ".agent-deck", "trae-events"), { recursive: true });
  const before = detectInstalledHarnesses({ homeDir: fakeHome, platform: "darwin", appDirs: [path.join(fakeHome, "Apps")], pathEntries: [] });
  assert.equal(before.detected.trae, false, "plugin trae-events dir alone must not mark Trae installed");

  fs.mkdirSync(path.join(fakeHome, "Apps", "Trae CN.app"), { recursive: true });
  const after = detectInstalledHarnesses({ homeDir: fakeHome, platform: "darwin", appDirs: [path.join(fakeHome, "Apps")], pathEntries: [] });
  assert.equal(after.detected.trae, true);
  assert.deepEqual(after.details.trae.via, ["app"]);
});

test("Trae delegation supports `traecli acp serve` when CLI exists and desktop handoff fallback when CLI is absent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-trae-acp-"));
  const argsFile = path.join(dir, "args.json");
  const mockCli = writeMockNodeBin(dir, "traecli", `
    const fs = require("fs");
    const readline = require("readline");
    fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === "session/new") {
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "trae-acp-1", configOptions: [] } });
      } else if (msg.method === "session/prompt") {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "trae-acp-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done via Trae ACP" } } } });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        process.exit(0);
      }
    });
  `);

  try {
    assert.equal(resolveInstalledAgentBinary("trae", mockCli), mockCli);
    const makeDelegatorPlugin = (vaultDir, noteFile, initialText, delegateTrae = {}) => {
      let noteText = initialText;
      const plugin = {
        settings: deepMerge(DEFAULTS, { delegate: { trae: { path: "", ...delegateTrae } }, dispatchSnapshot: false }),
        jobs: {},
        app: {
          vault: {
            adapter: { basePath: vaultDir },
            getAbstractFileByPath: (p) => (p === noteFile.path ? noteFile : null),
            read: async () => noteText,
            process: async (_f, fn) => { noteText = fn(noteText); },
            createFolder: async () => {},
            create: async () => ({}),
            modify: async () => {},
          },
          workspace: { getActiveViewOfType: () => null },
        },
        readNote: async () => noteText,
        saveJobs: () => {},
        saveJobsSoon: () => {},
        saveSettings: () => {},
        refreshUI: () => {},
        notice: () => {},
        usage: { meta: new Map() },
        modelById: () => null,
        modelsFor: () => [],
      };
      return new Delegator(plugin);
    };

    const fileAcp = { path: "2026_11_25_acp.md", basename: "2026_11_25_acp" };
    const dAcp = makeDelegatorPlugin(dir, fileAcp, "- TODO Test Trae delegation\n", { path: mockCli });
    const job = await dAcp.delegate({ agent: "trae", file: fileAcp, line: 0, lineText: "- TODO Test Trae delegation" });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (job.state === "done" || job.state === "error") return resolve();
        if (Date.now() > deadline) return reject(new Error(`timeout in state ${job.state}`));
        setTimeout(poll, 30);
      };
      poll();
    });
    assert.equal(job.state, "done", job.error || "");
    assert.equal(job.transport, "acp");
    assert.equal(job.sessionId, "trae-acp-1");
    assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, "utf8")), ["acp", "serve"]);
    assert.equal(canContinueSession({ agent: "trae", sid: "trae-acp-1", transport: "acp" }), true);
    assert.equal(canContinueSession({ agent: "trae", sid: "trae-desk-1", transport: "" }), false);

    // Journal link round-trip
    const link = J.linkLine("  ", "trae", "Trae Task", "trae-desk-1").trimEnd();
    assert.deepEqual(J.parseLink(link), { agent: "trae", sid: "trae-desk-1", title: "Trae Task" });
    assert.ok(J.isDeckBlockId(J.makeBlockId("trae-desk-1", "trae")));

    // Explicit desktop destination handoff
    const fileDesk = { path: "2026_11_25_desk.md", basename: "2026_11_25_desk" };
    const dDesk = makeDelegatorPlugin(dir, fileDesk, "- TODO Desktop handoff\n", { path: mockCli });
    let copied = "";
    let opened = "";
    dDesk.copyText = (txt) => { copied = txt; return true; };
    dDesk.openAgentApp = async (agent) => { opened = agent; return true; };
    const hJob = await dDesk.delegate({ agent: "trae", destination: "desktop", file: fileDesk, line: 0, lineText: "- TODO Desktop handoff" });
    assert.equal(hJob.handoff, true);
    assert.equal(hJob.agent, "trae");
    assert.equal(opened, "trae");
    assert.match(copied, /Desktop handoff/);

    // Automatic fallback when traecli is absent
    const missingBin = path.join(dir, "nonexistent-traecli");
    assert.equal(resolveInstalledAgentBinary("trae", missingBin), "");
    const fileFallback = { path: "2026_11_25_fb.md", basename: "2026_11_25_fb" };
    const dFallback = makeDelegatorPlugin(dir, fileFallback, "- TODO Auto handoff fallback\n", { path: missingBin });
    let fbCopied = "";
    let fbOpened = "";
    dFallback.copyText = (txt) => { fbCopied = txt; return true; };
    dFallback.openAgentApp = async (agent) => { fbOpened = agent; return true; };
    const fbJob = await dFallback.delegate({ agent: "trae", file: fileFallback, line: 0, lineText: "- TODO Auto handoff fallback" });
    assert.equal(fbJob.handoff, true);
    assert.equal(fbJob.agent, "trae");
    assert.equal(fbOpened, "trae");
    assert.match(fbCopied, /Auto handoff fallback/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const { maybePromptTraeHooks } = await import("../src/tracking/agent-watchers.js");

test("maybePromptTraeHooks prompts once when Trae is running and installs hooks on click", async () => {
  function makeEl(tag, opts = {}) {
    const el = {
      tagName: tag.toUpperCase(),
      cls: opts.cls || "",
      text: opts.text || "",
      children: [],
      createDiv(o) { const d = makeEl("div", o); el.children.push(d); return d; },
      createEl(t, o) { const c = makeEl(t, o); el.children.push(c); return c; },
    };
    return el;
  }

  const notices = [];
  class FakeNotice {
    constructor(content, duration) { this.content = content; this.duration = duration; this.hidden = false; notices.push(this); }
    hide() { this.hidden = true; }
  }

  let running = true;
  let installedCalls = 0;
  const promptEnv = { NoticeClass: FakeNotice, doc: { createDocumentFragment: () => makeEl("fragment") } };
  const plugin = {
    _unloaded: false,
    settings: { ...DEFAULTS, traeHooksPrompted: false },
    agentEnabled: (id) => id === "trae",
    traeHooksStatus: () => ({ installed: installedCalls > 0, outdated: false }),
    isTraeRunning: async () => running,
    saveSettings: async () => {},
    installTraeHooks: () => { installedCalls++; },
    notice: () => {},
    maybePromptTraeHooks() { return maybePromptTraeHooks(this, promptEnv); },
  };

  assert.equal(await plugin.maybePromptTraeHooks(), true);
  assert.equal(notices.length, 1);
  assert.ok(notices[0].content.children[0].text.includes("追踪 Trae 对话"));
  notices[0].content.children[1].children[0].onclick();
  assert.equal(installedCalls, 1);
  assert.equal(notices[0].hidden, true);
});

test.after(() => {
  process.env.HOME = origHome;
  if (process.platform === "win32") {
    if (origUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = origUserProfile;
    if (origAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = origAppData;
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

}
