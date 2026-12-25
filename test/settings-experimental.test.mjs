import test from "node:test";
import assert from "node:assert/strict";
import "./helpers/register-obsidian-stub.mjs";
const { renderMemoryMcpCard } = await import("../src/ui/settings/experimental.js");

function makeEl(tag = "div", opts = {}) {
  const el = {
    tag,
    cls: opts.cls || "",
    textContent: opts.text || "",
    value: "",
    disabled: false,
    children: [],
    listeners: {},
    createDiv(o = {}) {
      const child = makeEl("div", o);
      this.children.push(child);
      return child;
    },
    createEl(t, o = {}) {
      const child = makeEl(t, o);
      this.children.push(child);
      return child;
    },
    createSpan(o = {}) {
      const child = makeEl("span", o);
      this.children.push(child);
      return child;
    },
    setText(v) {
      this.textContent = String(v ?? "");
    },
    empty() {
      this.children = [];
    },
    querySelector(sel) {
      if (sel === ".ad-row__desc") {
        return this.children.find((c) => String(c.cls || "").includes("ad-row__desc")) || null;
      }
      return null;
    },
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    },
  };
  return el;
}

test("renderMemoryMcpCard renders telemetry row once, keeps callbacks idempotent, and uses v2 tool names", async () => {
  const rows = [];
  const toggles = [];
  const buttons = [];
  const mcpCard = makeEl("div", { cls: "ad-card" });
  const body = makeEl("div");
  const tab = {
    subOpen: {},
    tab: "experimental",
    card: () => mcpCard,
    registerToc: () => {},
    subDetails: (_p, _id, _title, _open, _label, opts = {}) => makeEl("div", opts),
    display: () => {},
    row(_parent, title, desc, buildRight) {
      const rowEl = makeEl("div", { cls: "ad-row", text: title });
      rowEl.createDiv({ cls: "ad-row__desc", text: desc });
      rows.push({ title, desc, el: rowEl });
      if (buildRight) buildRight(rowEl);
      return rowEl;
    },
    rowToggle(_parent, title, desc, val, onChange) {
      toggles.push({ title, desc, val, onChange });
      const rowEl = makeEl("div", { cls: "ad-row", text: title });
      rowEl.createDiv({ cls: "ad-row__desc", text: desc });
      rows.push({ title, desc, el: rowEl });
      return rowEl;
    },
    rowChoice() {},
    rowSegmented(_parent, title, desc) {
      const rowEl = makeEl("div", { cls: "ad-row", text: title });
      rowEl.createDiv({ cls: "ad-row__desc", text: desc });
      rows.push({ title, desc, el: rowEl });
      return rowEl;
    },
    bigButton(_parent, label, onClick) {
      const btn = makeEl("button", { text: label });
      btn.onClick = onClick;
      buttons.push(btn);
      return btn;
    },
  };
  tab.plugin = {
    vaultPath: "/tmp/nonexistent-vault-for-ui-test",
    app: { vault: { configDir: ".obsidian" } },
    settings: { dream: { mcp: { toolsMode: "all", allowWrite: false, excludeAiLogs: true, agentPrompt: "" } } },
    saveSettings() {},
    resolveMcpPaths: () => ({ scriptsDir: "", mqScript: "" }),
    contextCore: {
      clearVaultIndexCache() {},
      loadVaultIndex: () => ({ stats: { indexedFiles: 3 } }),
      peekVaultIndexStatus: () => ({ exists: true, ftsEngine: "sqlite-fts5", indexedFiles: 3, generatedCount: 0, privateCount: 0 }),
    },
  };

  renderMemoryMcpCard(tab, body);

  const countTelRows = () => rows.filter((r) => r.title.includes("近 7 天 MCP / Hook 遥测")).length;
  assert.equal(countTelRows(), 1, "telemetry row must render exactly once initially");

  const aiToggle = toggles.find((x) => x.title.includes("排除 AI 自动记录"));
  assert.ok(aiToggle);
  aiToggle.onChange(false);
  aiToggle.onChange(true);
  assert.equal(countTelRows(), 1, "toggling excludeAiLogs must not append duplicate telemetry rows");

  const rebuildBtn = buttons.find((b) => b.textContent === "重建本地索引");
  assert.ok(rebuildBtn);
  rebuildBtn.onClick();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(countTelRows(), 1, "clicking rebuild index must not append duplicate telemetry rows");

  const promptTa = mcpCard.children.flatMap((c) => c.children).find((c) => c.tag === "textarea");
  assert.ok(promptTa, "default MCP prompt textarea rendered");
  for (const name of ["context_brief", "memory_search", "memory_inspect", "task_checkpoint"]) {
    assert.ok(promptTa.value.includes(name), `default prompt should mention ${name}`);
  }
  for (const oldName of ["memory_index", "memory_profile", "handoff_propose"]) {
    assert.ok(!promptTa.value.includes(oldName), `default prompt must not mention removed v1 tool ${oldName}`);
  }
});
