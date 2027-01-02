// Node 24, after npm run build. Pass a second production bundle to compare against main.js.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DEFAULT_CM_STUB, DEFAULT_OBSIDIAN_STUB } from "../test/helpers/load-plugin.mjs";

const now = Date.UTC(2027, 0, 1, 18);
const count = 2000;
const sid = i => String(i).padStart(8, "0") + "-aaaa-4444-8888-" + String(i).padStart(12, "0");
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function fixtures(logs) {
  fs.mkdirSync(logs, { recursive: true });
  for (let i = 0; i < count; i++) {
    const rows = [];
    for (let j = 0; j < 6; j++) {
      const timestamp = new Date(now - Math.floor(i / 80) * 86400000 - (120 - i % 80 - j) * 60000).toISOString();
      const tag = i + "-" + j;
      const common = { sessionId: sid(i), timestamp, cwd: "/projects/project" + Math.floor(i / 10) % 12 };
      rows.push({
        ...common, type: "user", uuid: "u" + tag, message: { content: "检查项目构建结果 " + tag },
        ...(i % 5 === 4 && j === 0 && { forkedFrom: { sessionId: sid(i - 1), messageUuid: "origin" } }),
      }, {
        ...common, type: "assistant", message: {
          id: "a" + tag, model: "claude", stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 17 },
          content: [{ type: "text", text: "已核对构建清单并保留历史记录 " + tag }],
        },
      });
    }
    const file = path.join(logs, sid(i) + ".jsonl");
    fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    fs.utimesSync(file, now / 1000, now / 1000);
  }
}

async function sample(phase) {
  const root = process.cwd();
  assert.equal(fs.realpathSync(os.homedir()), fs.realpathSync(root));
  assert.equal(process.env.AGENT_DECK_HOME, path.join(process.env.HOME, ".agent-deck"));
  assert.match(path.basename(path.dirname(root)), /^agent-deck-bench-/);
  const vault = path.join(root, "vault");
  const require = createRequire(path.join(root, "plugin.cjs"));
  registerHooks({ resolve(spec, ctx, next) {
    if (spec === "obsidian" || spec.startsWith("@codemirror/")) {
      return next(path.join(root, spec === "obsidian" ? "obs.mjs" : "cm.mjs"), ctx);
    }
    return next(spec, ctx);
  } });
  require("obsidian");
  require("@codemirror/view");
  Date.now = () => now;
  const layouts = [], ms = {}, checks = {};
  const original = "手写备注 [[保留]] ^123456\n```\n- TODO 示例\n```\n";
  let journal = original, file;
  let start = performance.now();
  const Plugin = require("./plugin.cjs");
  ms.module = performance.now() - start;
  const p = new Plugin();
  p.manifest = { id: "agent-deck" };
  p._stateDbPath = path.join(root, "state.sqlite");
  p.app = {
    vault: {
      adapter: { getBasePath: () => vault }, on() {},
      getAbstractFileByPath: key => file?.path === key ? file : null,
      read: async () => journal,
      process: async (_, fn) => { journal = fn(journal); },
    },
    workspace: { onLayoutReady(fn) { layouts.push(fn); }, iterateAllLeaves() {}, getActiveViewOfType() { return null; }, trigger() {}, on() {} },
    plugins: { plugins: {} },
  };
  p.loadData = async () => ({
    showMenuBar: false, importNautilus: false, harnessesDetected: { version: 8 }, dayCutoff: 0,
    primaryAgents: ["claude"], agentHistory: { claude: -1 }, autoLogBatch: 80, autoLogGranularity: "round",
    autoLogDetail: "detailed", journalAutoWrite: true, autoLogProvider: "api", autoLogApiUrl: "",
  });
  p.saveData = async () => {};
  p.setupRibbon = p.refreshUI = () => {};
  await p.onload();
  ms.register = performance.now() - start;
  // Run restoration and script installation without invoking host watchers, timers or the scheduled scan.
  layouts[0]();
  await p._usageReady;
  ms.restore = performance.now() - start - ms.register;
  p.kernel.memory.installRuntimeMemoryScripts();
  ms.startup = performance.now() - start;
  ms.scripts = ms.startup - ms.restore - ms.register;
  assert(p.localStateDb?.isOpen());
  const u = p.usage;
  u.roots = () => [[path.join(root, ".claude", "projects", "demo"), "claude"]];
  if (phase === "cold") {
    start = performance.now();
    const touched = await u.scan({ agent: "claude" });
    p.store.rebuild(u);
    ms.scan = performance.now() - start;
    assert.equal(touched.size, 25);
    start = performance.now();
    const again = await u.scan({ agent: "claude" });
    ms.warmScan = performance.now() - start;
    assert.equal(again.size, 0);
  }
  assert.deepEqual(u.errors, []);
  assert.equal(u.files.size, count);
  assert.equal(u.meta.size, count);
  const day = p.autoLog.dayKey();
  const summary = u.summary(day);
  assert.equal(summary.list.length, 80);
  assert.equal(summary.out, 8160);
  checks.meta = digest([...u.meta].sort(([a], [b]) => a.localeCompare(b)));
  checks.usage = digest(p.store.days);
  if (phase === "cold") {
    file = { path: p.autoLog.journalPath(day), extension: "md" };
    p.autoLog.ask = async items => new Map(items.map(({ x }) =>
      [x.sid, { label: "构建 " + x.sid.slice(-4), summary: "已核对清单", kind: "code" }]));
    for (const key of ["journal", "refresh", "mixed"]) {
      if (key === "mixed") journal += "\n- DONE 手动完成 [[保留]] ^654321\n";
      start = performance.now();
      const report = await p.autoLog.run({ notify: false });
      ms[key] = performance.now() - start;
      assert(!report.error, report.error);
      assert(journal.includes(original));
      assert.equal(Object.keys(p.settings.autoLogState[day]).length, 64);
      checks[key] = digest([journal, p.settings.autoLogState, p.settings.workLog, p.settings.autoLogSeen]);
    }
    checks.after = digest([...u.meta]);
    const repeats = [];
    for (let i = 0; i < 9; i++) {
      start = performance.now();
      const delta = await u.scan({ agent: "claude" });
      repeats.push(performance.now() - start);
      assert.equal(delta.size, 0);
      assert.deepEqual(u.errors, []);
    }
    ms.steadyScan = repeats.sort((a, b) => a - b)[4];
  }
  p.onunload();
  for (const cleanup of p.cleanups) cleanup();
  return { ms, checks };
}

function compare() {
  const bundles = { current: path.resolve(import.meta.dirname, "../main.js") };
  if (process.argv[2]) bundles.baseline = path.resolve(process.argv[2]);
  const names = Object.keys(bundles);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-bench-"));
  const home = path.join(root, "home");
  const samples = [], expected = {};
  try {
    for (let i = 0; i < 7; i++) {
      for (const name of names.reverse()) {
        fs.mkdirSync(path.join(home, "vault", ".obsidian", "plugins", "agent-deck"), { recursive: true });
        fixtures(path.join(home, ".claude", "projects", "demo"));
        fs.writeFileSync(path.join(home, "obs.mjs"), DEFAULT_OBSIDIAN_STUB);
        fs.writeFileSync(path.join(home, "cm.mjs"), DEFAULT_CM_STUB);
        fs.copyFileSync(bundles[name], path.join(home, "plugin.cjs"));
        for (const phase of ["cold", "hot"]) {
          const stdout = execFileSync(process.execPath, [import.meta.filename, "--sample", phase], {
            cwd: home, windowsHide: true, encoding: "utf8",
            env: { TZ: "UTC", HOME: home, USERPROFILE: home, AGENT_DECK_HOME: path.join(home, ".agent-deck"),
              PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
          });
          const { ms, checks } = JSON.parse(stdout);
          expected[phase] ??= checks;
          assert.deepEqual(checks, expected[phase], name + " " + phase + " output drift");
          samples.push({ name, phase, ms });
        }
        fs.rmSync(home, { recursive: true, force: true });
      }
    }
    const medians = {};
    for (const name of names) for (const phase of ["cold", "hot"]) {
      const rows = samples.filter(s => s.name === name && s.phase === phase);
      medians[name + "-" + phase] = Object.fromEntries(Object.keys(rows[0].ms).map(key =>
        [key, rows.map(r => r.ms[key]).sort((a, b) => a - b)[Math.floor(rows.length / 2)]]));
    }
    const builds = Object.fromEntries(names.map(name =>
      [name, createHash("sha256").update(fs.readFileSync(bundles[name])).digest("hex")]));
    console.log(JSON.stringify({ medians, checks: expected, builds, node: process.version, platform: process.platform, arch: process.arch, samples }, null, 2));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--sample") console.log(JSON.stringify(await sample(process.argv[3])));
else compare();
