import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFakeElement, loadPluginBundle } from "./helpers/load-plugin.mjs";

const {
  flashRulerTarget,
  hideAttentionRuler,
  renderAttentionRuler,
  renderPinDock,
  renderStepRuler,
  runRulerJump,
  setLanguage,
} = await loadPluginBundle(`
  export * from "./src/ui/project-attention-ruler.js";
  export { setLanguage } from "./src/i18n.js";
`);
setLanguage("en");

function element(tag = "div", opts = {}) {
  const el = createFakeElement(tag, opts);
  el.style = {
    vars: {},
    setProperty(k, v) { this.vars[k] = v; },
  };
  el.createEl = (childTag, o = {}) => el.appendChild(element(childTag, o));
  el.createDiv = (o = {}) => el.createEl("div", o);
  el.createSpan = (o = {}) => el.createEl("span", o);
  el.appendChild = (child) => el.insertBefore(child, null);
  el.insertBefore = (child, before) => {
    if (child === before) return child;
    child.parent?.removeChild?.(child);
    const idx = before ? el.children.indexOf(before) : el.children.length;
    el.children.splice(idx >= 0 ? idx : el.children.length, 0, child);
    child.parent = el;
    return child;
  };
  el.removeChild = (child) => {
    const idx = el.children.indexOf(child);
    if (idx >= 0) el.children.splice(idx, 1);
    child.parent = null;
    return child;
  };
  el.remove = () => el.parent?.removeChild?.(el);
  Object.defineProperties(el, {
    parentNode: { get: () => el.parent },
    firstChild: { get: () => el.children[0] || null },
    nextSibling: { get: () => el.parent?.children[el.parent.children.indexOf(el) + 1] || null },
  });
  return el;
}

test("renderAttentionRuler builds segments, shingles, bottom priority, escalation, hover tip, and drag reorder", () => {
  const host = element();
  const clicks = [];
  const reorders = [];
  const groups = [
    {
      key: "attention",
      bars: [
        { key: "t1", title: "Fix auth", tone: "failed", height: 100, tier: 2, pinned: true, priority: { tier: "p0" }, stateLabel: "ERRORED", projectName: "Alpha", agent: "codex" },
        { key: "t2", title: "Review PR", tone: "review", height: 100, tier: 1, priority: { tier: "p1" }, stateLabel: "NEEDOK" },
      ],
    },
    {
      key: "settled",
      bars: [
        { key: "t3", title: "Done task", tone: "done", height: 40, tier: 0, priority: { tier: "" } },
      ],
    },
  ];
  renderAttentionRuler(host, {
    groups,
    selectedKey: "t2",
    escalating: new Map([["t2", 68]]),
  }, {
    onSelect: (bar) => clicks.push(bar.key),
    onReorder: (g, src, dst, after) => reorders.push([g, src, dst, after]),
  });

  assert.equal(host.hidden, false);
  const barsEl = host._barsEl;
  assert.equal(barsEl.children.length, 4, "2 attention bars + 1 separator + 1 settled bar");
  assert.equal(barsEl.children[2].classList.contains("ad-ruler__sep"), true);

  const b1 = barsEl.children[0];
  const b2 = barsEl.children[1];
  assert.equal(b1.dataset.tone, "failed");
  assert.equal(b1.dataset.prio, "p0");
  assert.equal(b1.getAttribute("aria-label"), undefined, "bar must not set aria-label so Obsidian does not render duplicate native tooltip");
  assert.equal(b1._srEl.textContent, "Fix auth");
  assert.equal(b1.classList.contains("is-pinned"), true);
  assert.equal(b1.classList.contains("has-shingles"), true);
  assert.equal(b1._colEl.classList.contains("ad-ruler__col"), true);
  assert.equal(b1._baseEl.parentNode, b1._colEl);
  assert.equal(b1._shingleEls[0].parentNode, b1._colEl);
  assert.equal(b1._shingleEls.length, 2);
  assert.equal(b2.classList.contains("is-selected"), true);
  assert.equal(b2.classList.contains("is-escalating"), true);
  assert.equal(b2.style.vars["--ad-from-h"], "68%");

  host.getBoundingClientRect = () => ({ left: 0, width: 320 });
  host._tipEl.getBoundingClientRect = () => ({ width: 220 });
  b1.getBoundingClientRect = () => ({ left: 4, width: 14 });
  b1.events.mouseenter();
  assert.equal(b1.classList.contains("is-dock-hover"), true);
  assert.equal(b2.classList.contains("is-dock-near"), true);
  assert.equal(host._tipEl.hidden, false);
  assert.equal(host._tipEl.style.vars["--ad-tip-x"], "0px", "left-edge tooltip clamps to 0px without overflowing container left");
  const lastBar = barsEl.children[3];
  lastBar.getBoundingClientRect = () => ({ left: 300, width: 14 });
  lastBar.events.mouseenter();
  assert.equal(host._tipEl.style.vars["--ad-tip-x"], "100px", "right-edge tooltip clamps cleanly within host width");
  barsEl.events.mouseleave();
  assert.equal(host._tipEl.hidden, true);

  b1.events.click({ stopPropagation() {} });
  assert.deepEqual(clicks, ["t1"]);

  b1.events.dragstart({ dataTransfer: { setData() {} } });
  b2.events.dragover({ preventDefault() {}, clientX: 90, dataTransfer: {} });
  assert.equal(b2.classList.contains("is-drop-after"), true);
  b2.events.drop({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(reorders, [["attention", "t1", "t2", true]]);
});

test("renderPinDock caps at 5 items and supports select + unpin", () => {
  const host = element();
  const selected = [];
  const unpinned = [];
  const items = Array.from({ length: 7 }, (_, i) => ({
    key: `p${i}`, title: `Proj ${i}`, tone: i === 0 ? "failed" : "doing", badge: i === 0 ? "1" : "",
  }));
  renderPinDock(host, items, {
    onSelect: (it) => selected.push(it.key),
    onUnpin: (it) => unpinned.push(it.key),
  });
  assert.equal(host.hidden, false);
  assert.equal(host._listEl.children.length, 5);
  host._listEl.children[0].events.click({ stopPropagation() {} });
  host._listEl.children[1]._unpinEl.events.click({ stopPropagation() {} });
  assert.deepEqual(selected, ["p0"]);
  assert.deepEqual(unpinned, ["p1"]);

  renderPinDock(host, []);
  assert.equal(host.hidden, true);
});

test("renderStepRuler renders chronological steps and dispatches selection", () => {
  const host = element();
  const picked = [];
  renderStepRuler(host, [
    { id: "s1", tone: "doing", resolved: true, label: "Step 1" },
    { id: "s2", tone: "review", resolved: false, label: "Step 2" },
  ], {
    selectedId: "s2",
    onSelect: (s) => picked.push(s.id),
  });
  assert.equal(host.hidden, false);
  assert.equal(host.children.length, 2);
  assert.equal(host.children[0]._fillEl.classList.contains("is-resolved"), true);
  assert.equal(host.children[1].getAttribute("aria-pressed"), "true");
  host.children[0].events.click();
  assert.deepEqual(picked, ["s1"]);
});

test("flashRulerTarget, hideAttentionRuler, and runRulerJump handle non-Array HTMLCollection siblings and fallback chain", () => {
  const parent = element();
  const c1 = parent.createDiv();
  const c2 = parent.createDiv();
  c1.classList.add("is-selected-bar");
  let scrolled = null;
  c2.scrollIntoView = (opts) => { scrolled = opts; };
  // Simulate browser HTMLCollection (iterable without Array.prototype.find)
  const htmlCollection = {
    0: c1,
    1: c2,
    length: 2,
    [Symbol.iterator]: function* () {
      yield c1;
      yield c2;
    },
  };

  assert.equal(flashRulerTarget(c2, { block: "center", siblings: htmlCollection }), true);
  assert.deepEqual(scrolled, { block: "center", inline: "nearest", behavior: "auto" });
  assert.equal(c1.classList.contains("is-selected-bar"), false);
  assert.equal(c2.classList.contains("is-selected-bar"), true);
  assert.equal(c2.classList.contains("is-flash"), true);
  c2.events.animationend();
  assert.equal(c2.classList.contains("is-flash"), false);

  // Repeat click re-adds .is-flash cleanly
  assert.equal(flashRulerTarget(c2, { block: "start", siblings: htmlCollection }), true);
  assert.equal(c2.classList.contains("is-flash"), true);
  assert.equal(flashRulerTarget(null), false);

  const tried = [];
  assert.equal(runRulerJump([
    () => { tried.push("first"); return false; },
    () => { tried.push("second"); return true; },
    () => { tried.push("third"); return true; },
  ]), true);
  assert.deepEqual(tried, ["first", "second"]);
  assert.equal(runRulerJump([() => false]), false);

  const host = element();
  renderAttentionRuler(host, { groups: [{ key: "a", bars: [{ key: "b1", title: "One" }] }] });
  assert.equal(host.hidden, false);
  assert.equal(host._rulerBarEls.length, 1);
  hideAttentionRuler(host);
  assert.equal(host.hidden, true);
  assert.equal(host._barsEl.children.length, 0);
  assert.deepEqual(host._rulerBarEls, []);
});

test("flashRulerTarget pins target card strictly flush to scroller top with dynamic --ad-jump-pad runway and horizontal scroll", () => {
  const columnsScroller = element("div", { cls: "ad-project-task-board__columns", attr: { "data-ad-scroll": "x" } });
  columnsScroller.scrollLeft = 0;
  columnsScroller.clientWidth = 400;
  columnsScroller.scrollWidth = 900;
  columnsScroller.getBoundingClientRect = () => ({ left: 100, right: 500, top: 80, bottom: 700, width: 400, height: 620 });
  const hScrollCalls = [];
  columnsScroller.scrollTo = (opts) => hScrollCalls.push(opts);

  const col = columnsScroller.createDiv({ cls: "ad-project-task-board__column" });
  const vScroller = col.createDiv({ cls: "ad-project-task-board__cards", attr: { "data-ad-scroll": "y" } });
  vScroller.scrollTop = 40;
  vScroller.clientTop = 2;
  vScroller.clientHeight = 300;
  vScroller.scrollHeight = 520;
  vScroller.getBoundingClientRect = () => ({ left: 520, right: 740, top: 120, bottom: 422, width: 220, height: 302 });
  const vScrollCalls = [];
  vScroller.scrollTo = (opts) => vScrollCalls.push(opts);

  const topCard = vScroller.createDiv({ cls: "ad-ptb-card" });
  topCard.getBoundingClientRect = () => ({ left: 522, right: 738, top: 82, bottom: 160, width: 216, height: 78 });

  const bottomCard = vScroller.createDiv({ cls: "ad-ptb-card" });
  bottomCard.getBoundingClientRect = () => ({ left: 522, right: 738, top: 480, bottom: 580, width: 216, height: 100 });

  // Jump to bottom card inside an off-screen column
  assert.equal(flashRulerTarget(bottomCard, { block: "start", inline: "center" }), true);
  // H-scroll: (522 - 100) - (400 - 216)/2 = 422 - 92 = 330
  assert.deepEqual(hScrollCalls, [{ left: 330, behavior: "auto" }]);
  // V-scroll targetTop = 40 + (480 - (120 + 2)) = 398
  // neededPad = 398 + 300 - 520 = 178
  assert.equal(vScroller.style.vars["--ad-jump-pad"], "178px");
  assert.deepEqual(vScrollCalls, [{ top: 398, behavior: "auto" }]);

  // Next jump to top card clears temporary bottom runway
  vScroller.scrollTop = 398;
  vScroller.scrollHeight = 520 + 178;
  topCard.getBoundingClientRect = () => ({ left: 522, right: 738, top: -276, bottom: -198, width: 216, height: 78 });
  assert.equal(flashRulerTarget(topCard, { block: "start", inline: "nearest" }), true);
  assert.equal(vScroller.style.vars["--ad-jump-pad"], "0px");
  assert.equal(vScrollCalls[1].top, 0);

  // Switching to another scroller clears previous scroller's padding
  const listScroller = element("div", { cls: "ad-project-task-board__list", attr: { "data-ad-scroll": "y" } });
  listScroller.scrollTop = 0;
  listScroller.clientHeight = 300;
  listScroller.scrollHeight = 400;
  listScroller.getBoundingClientRect = () => ({ left: 0, right: 500, top: 100, bottom: 400, width: 500, height: 300 });
  listScroller.scrollTo = () => {};
  const listGroup = listScroller.createDiv({ cls: "ad-project-task-board__list-group" });
  const listCards = listGroup.createDiv({ cls: "ad-project-task-board__cards" });
  const listCard = listCards.createDiv({ cls: "ad-ptb-card" });
  listCard.getBoundingClientRect = () => ({ left: 20, right: 480, top: 280, bottom: 360, width: 460, height: 80 });

  assert.equal(flashRulerTarget(bottomCard, { block: "start", inline: "center" }), true);
  assert.ok(Number.parseInt(vScroller.style.vars["--ad-jump-pad"], 10) > 0);
  assert.equal(flashRulerTarget(listCard, { block: "start" }), true);
  assert.equal(vScroller.style.vars["--ad-jump-pad"], "0px");
  assert.equal(listScroller.style.vars["--ad-jump-pad"], "80px");
});

test("ruler, pin dock, and step ruler propagate data-color and tokens.css matches keyword.css hexes", () => {
  const host = element();
  renderAttentionRuler(host, {
    groups: [
      {
        key: "attention",
        bars: [
          { key: "k1", title: "Need confirm", tone: "review", colorTone: "needok", height: 100, segment: "attention", stateLabel: "等你" },
          { key: "k2", title: "Run agent", tone: "doing", colorTone: "delegated", height: 68, segment: "active", stateLabel: "委派" },
        ],
      },
    ],
  });
  const [b1, b2] = host._barsEl.children;
  assert.equal(b1.dataset.tone, "review");
  assert.equal(b1.dataset.color, "needok");
  assert.equal(b2.dataset.tone, "doing");
  assert.equal(b2.dataset.color, "delegated");

  b1.events.mouseenter();
  const tipState = host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-state"))[0];
  assert.equal(tipState?.dataset.tone, "review");
  assert.equal(tipState?.dataset.color, "needok");

  const pinHost = element();
  renderPinDock(pinHost, [{ key: "k1", title: "Need confirm", tone: "review", colorTone: "waiting" }]);
  assert.equal(pinHost._listEl.children[0]._dotEl.dataset.tone, "review");
  assert.equal(pinHost._listEl.children[0]._dotEl.dataset.color, "waiting");

  const stepHost = element();
  renderStepRuler(stepHost, [{ id: "st1", tone: "doing", colorTone: "queued", resolved: false }]);
  assert.equal(stepHost.children[0]._fillEl.dataset.tone, "doing");
  assert.equal(stepHost.children[0]._fillEl.dataset.color, "queued");

  const tokensCss = fs.readFileSync(path.resolve("src/styles/base/tokens.css"), "utf8");
  const keywordCss = fs.readFileSync(path.resolve("src/styles/views/keyword.css"), "utf8");
  const tokenVal = (name) => tokensCss.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
  const kwVal = (kw) => {
    const k = kw.toUpperCase();
    const toHex = keywordCss.match(new RegExp(`\\[data-task-keyword='${k}'\\]\\s*\\{[^}]*--tsq-kw-to:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    if (toHex) return toHex.toLowerCase();
    return keywordCss.match(new RegExp(`\\[data-task-keyword='${k}'\\][^{]*\\{[^}]*--tsq-kw:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
  };

  assert.equal(tokenVal("--ad-ruler-failed"), kwVal("FAILED"));
  assert.equal(tokenVal("--ad-ruler-hitlimit"), kwVal("HITLIMIT"));
  assert.equal(tokenVal("--ad-ruler-toreview"), kwVal("TOREVIEW"));
  assert.equal(tokenVal("--ad-ruler-review"), kwVal("TOREVIEW"));
  assert.equal(tokenVal("--ad-ruler-needok"), kwVal("NEEDOK"));
  assert.equal(tokenVal("--ad-ruler-waiting"), kwVal("WAITING"));
  assert.equal(tokenVal("--ad-ruler-doing"), kwVal("DOING"));
  assert.equal(tokenVal("--ad-ruler-delegated"), kwVal("DELEGATED"));
  assert.equal(tokenVal("--ad-ruler-queued"), kwVal("QUEUED"));
  assert.equal(tokenVal("--ad-ruler-paused"), kwVal("PAUSED"));
  assert.equal(tokenVal("--ad-ruler-suspended"), kwVal("SUSPENDED"));
  assert.equal(tokenVal("--ad-ruler-todo"), kwVal("TODO"));
  assert.equal(tokenVal("--ad-ruler-todo4ai"), kwVal("todo4AI"));
  assert.equal(tokenVal("--ad-ruler-done"), kwVal("DONE"));
  assert.equal(tokenVal("--ad-ruler-cancelled"), kwVal("CANCELLED"));
});

test("renderAttentionRuler never falls back to project or agent metadata, and supports structured project/parent/detail", () => {
  const host = element();
  renderAttentionRuler(host, {
    groups: [
      {
        key: "attention",
        bars: [
          {
            key: "t-plain",
            title: "Verify hover tooltip",
            parentTitle: "Workbench polish",
            detail: "Full task context line 1\nLine 2",
            tone: "doing",
            stateLabel: "DOING",
            projectName: "SecretProj",
            agent: "antigravity",
          },
          {
            key: "t-all",
            title: "Cross project item",
            detail: "Needs confirmation",
            tone: "review",
            stateLabel: "NEEDOK",
            projectName: "Alpha",
            agent: "codex",
          },
        ],
      },
    ],
  });

  const [bPlain, bAll] = host._barsEl.children;
  bPlain.events.mouseenter();
  assert.equal(host._tipEl.classList.contains("has-project"), false);
  assert.equal(host._tipEl.classList.contains("has-detail"), true);
  assert.equal(host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-project")).length, 0);
  assert.equal(host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-meta")).length, 0);
  assert.equal(
    host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-title"))[0]?.textContent,
    "Workbench polish / Verify hover tooltip",
  );
  assert.equal(
    host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-detail"))[0]?.textContent,
    "Full task context line 1\nLine 2",
  );
  assert.equal(host._tipEl.textContent.includes("SecretProj"), false);
  assert.equal(host._tipEl.textContent.includes("antigravity"), false);

  // Re-render with describeProject enabled (All Projects mode)
  renderAttentionRuler(host, {
    groups: [{ key: "attention", bars: [bAll._bar] }],
  }, {
    describeProject: (bar) => bar.projectName || "",
    describeMeta: () => "",
  });
  host._barsEl.children[0].events.mouseenter();
  assert.equal(host._tipEl.classList.contains("has-project"), true);
  const headEl = host._tipEl.children[0];
  assert.equal(headEl.classList.contains("ad-ruler__tip-head"), true);
  assert.equal(headEl.findAll((c) => c.classList?.contains("ad-ruler__tip-project"))[0]?.textContent, "Alpha");
  assert.equal(headEl.findAll((c) => c.classList?.contains("ad-ruler__tip-title")).length, 0);
  assert.equal(host._tipEl.children[1]?.classList?.contains("ad-ruler__tip-title"), true);
  assert.equal(host._tipEl.children[1]?.textContent, "Cross project item");
  assert.equal(host._tipEl.textContent.includes("codex"), false);
});
