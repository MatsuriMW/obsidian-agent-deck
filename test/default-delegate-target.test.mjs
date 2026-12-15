import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(
  `export async function resolve(s, c, next) {
    if (s.endsWith(".png")) return { url: "data:text/javascript,export default '';", shortCircuit: true };
    if (s.startsWith("@codemirror/")) {
      return { url: "data:text/javascript,export const EditorView={};export const Decoration={};export const WidgetType=class{};export const ViewPlugin={fromClass:()=>({})};export const EditorState={};export const StateEffect={define:()=>({})};export const StateField={define:()=>({})};export const RangeSetBuilder=class{};export const Prec={high:x=>x,low:x=>x};export const syntaxTree=()=>{};export const foldedRanges=()=>{};export const foldEffect={};export const unfoldEffect={};", shortCircuit: true };
    }
    if (s === "obsidian") return {
      url: "data:text/javascript," + encodeURIComponent(\`
        export class Modal { constructor(app) { this.app = app; } open() { globalThis.__lastModal = this; } close() {} }
        export class FuzzySuggestModal extends Modal {}
        export class SuggestModal extends Modal {}
        export class EditorSuggest {}
        export class Notice {}
        export class Menu {}
        export class MarkdownView {}
        export class ItemView {}
        export class PluginSettingTab {}
        export class Setting {}
        export class Component {}
        export class TFile {}
        export class TFolder {}
        export const MarkdownRenderer = {};
        export const Platform = {};
        export function setIcon() {}
        export function normalizePath(p) { return p; }
        export function debounce(fn) { return fn; }
      \`),
      shortCircuit: true,
    };
    return next(s, c);
  }`,
));

const { DEFAULTS, deepMerge, syncDelegationSettings } = await import("../src/constants.js");
const { pickDefaultDelegateTarget, pickBackgroundDelegateTarget } = await import("../src/harness-detect.js");
const { defaultTargetState } = await import("../src/ui/settings/delegate.js");
const { openBatchStagedModal } = await import("../src/staged-queue-controller.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-default-target-"));
const missingCodebuddy = path.join(tmp, "missing-codebuddy");
const fakeCodebuddy = path.join(tmp, "codebuddy");
fs.writeFileSync(fakeCodebuddy, "");
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function settingsWith(overrides = {}) {
  const s = deepMerge(DEFAULTS, { primaryAgents: ["dsh"], ...overrides });
  s.delegate.workbuddy.path = missingCodebuddy;
  return s;
}

test("default target: an explicitly chosen handoff-only Agent is kept; auto-pick only takes background-capable Agents", () => {
  const s = settingsWith();
  assert.equal(pickDefaultDelegateTarget(s, "teleagent"), "teleagent", "TeleAgent (copy + open handoff) may be the default target");
  assert.equal(pickDefaultDelegateTarget(s, "workbuddy"), "workbuddy", "WorkBuddy without the CLI may still be chosen (it hands off)");
  assert.equal(pickDefaultDelegateTarget(s, "qwenwork"), "dsh", "tracking-only Agents are never a default target");
  s.agents.teleagent = false;
  assert.equal(pickDefaultDelegateTarget(s, "teleagent"), "dsh", "disabled target falls back");
  assert.equal(pickDefaultDelegateTarget(settingsWith({ primaryAgents: [] }), ""), "claude", "auto-pick follows delegate order among background-capable Agents");
});

test("pickBackgroundDelegateTarget: one rule for unattended consumers — handoff-only defaults fall back to the first background-capable Agent", () => {
  const s = settingsWith();
  assert.equal(pickBackgroundDelegateTarget(s, "codex"), "codex");
  assert.equal(pickBackgroundDelegateTarget(s, "teleagent"), "dsh", "TeleAgent default → primary background Agent");
  assert.equal(pickBackgroundDelegateTarget(s, "workbuddy"), "dsh", "WorkBuddy without the CLI → fallback");
  s.delegate.workbuddy.path = fakeCodebuddy;
  assert.equal(pickBackgroundDelegateTarget(s, "workbuddy"), "workbuddy", "WorkBuddy with the CLI runs unattended itself");
  const noPrimary = settingsWith({ primaryAgents: [] });
  for (const id of ["claude", "codex"]) noPrimary.agents[id] = false;
  assert.equal(pickBackgroundDelegateTarget(noPrimary, "teleagent"), "dsh", "first enabled background Agent in delegate order");
});

test("settings load keeps a handoff-only default target instead of resetting it to Claude", () => {
  assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { delegate: { target: "teleagent" } })).delegate.target, "teleagent");
  assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { delegate: { target: "qwenwork" } })).delegate.target, "claude");
  assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { delegate: { target: "nope" } })).delegate.target, "claude");
});

test("default target picker state comes from capabilities, with a visible reason for handoff-only and unavailable Agents", () => {
  assert.deepEqual(defaultTargetState("claude"), { selectable: true, reason: "" });
  assert.deepEqual(defaultTargetState("workbuddy", { path: fakeCodebuddy }), { selectable: true, reason: "" });
  assert.deepEqual(defaultTargetState("workbuddy", { path: missingCodebuddy }), { selectable: true, reason: "没检测到命令行，暂不能后台执行：点把手会复制任务并唤起客户端" });
  assert.deepEqual(defaultTargetState("teleagent"), { selectable: true, reason: "桌面版没有后台接口：点把手会复制任务并唤起客户端" });
  assert.deepEqual(defaultTargetState("qwenwork"), { selectable: false, reason: "只追踪会话，没有委派入口" });
});

test("batch staged dispatch never fans out copy handoffs: items without an explicit @agent use the background rule", async () => {
  const settings = settingsWith({ delegate: { target: "teleagent" } });
  settings.delegate.workbuddy.path = missingCodebuddy;
  const note = "- todo4AI 整理周报\n- todo4AI @teleagent 发给同事\n";
  const file = { path: "note.md", basename: "note" };
  const plugin = {
    settings,
    vaultPath: tmp,
    jobs: {},
    app: { vault: { getAbstractFileByPath: (p) => (p === file.path ? file : null) } },
    readNote: async () => note,
    agentEnabled: (id) => settings.agents[id] !== false || settings.primaryAgents.includes(id),
    defaultTarget: () => pickDefaultDelegateTarget(settings, settings.delegate.target),
  };
  globalThis.__lastModal = null;
  await openBatchStagedModal(plugin, [
    { path: file.path, line: 0, lineText: "- todo4AI 整理周报", agent: "teleagent", hasExplicitAgent: false },
    { path: file.path, line: 1, lineText: "- todo4AI @teleagent 发给同事", agent: "teleagent", hasExplicitAgent: true },
  ]);
  const entries = globalThis.__lastModal?.entries || [];
  assert.deepEqual(entries.map((e) => e.agent), ["dsh", "teleagent"]);
  assert.equal(entries[1].destination, "desktop", "an explicit @teleagent item still hands off as the user asked");
});
