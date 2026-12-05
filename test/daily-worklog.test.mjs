import assert from "node:assert/strict";
import test from "node:test";
import { collectWorklog, mergeWorklog, updateDailyWorklog } from "../src/daily-worklog.js";

const diary = [
  "- TODO A 14:00 @codex 核对订单 ^order",
  "  - ⏱ 11:15–11:45 · Codex",
  "  - 第2轮：发现两处异常 <!-- ad-turn:fixture:2 -->",
  "  - 第1轮：开始核对 <!-- ad-turn:fixture:1 -->",
  "- DONE 09:00 整理资料",
  "- TODO 无时间事项",
  "~~~md",
  "- DONE 07:00 围栏示例",
  "~~~",
].join("\n");

test("worklog uses recorded clocks and status and sorts tasks without inventing time", () => {
  const rows = collectWorklog(diary);
  assert.deepEqual(rows.map(({ title, time, status }) => [title, time, status]), [
    ["整理资料", "09:00", "DONE"],
    ["核对订单", "11:15–11:45", "TODO"],
    ["无时间事项", "", "TODO"],
  ]);
  assert.equal(rows[1].outcome, "发现两处异常");
});

test("incremental worklog updates retain manual lines and edited entries", () => {
  const rows = collectWorklog(diary);
  const base = mergeWorklog("# 工作日志\n\n手写复盘\n", rows, new Map([[rows[0].id, "资料已整理"]]));
  const edited = base.replace("资料已整理", "我自己补充了复盘") + "\n手写尾注\n";
  const fresh = collectWorklog(diary.replace("- TODO A", "- DONE A") + "\n- DONE 08:00 新增条目");
  const updated = mergeWorklog(edited, fresh, new Map([[fresh[2].id, "完成订单核对"]]));
  assert.match(updated, /手写复盘/);
  assert.match(updated, /我自己补充了复盘/);
  assert.match(updated, /手写尾注/);
  assert.match(updated, /11:15–11:45.*DONE.*完成订单核对/);
  assert.equal((updated.match(/核对订单/g) || []).length, 1);
  assert.ok(updated.indexOf("08:00") < updated.indexOf("09:00"));
  assert.ok(updated.indexOf("09:00") < updated.indexOf("11:15"));
});

test("update uses the selected agent only for changed entries; private journals are excluded", async () => {
  const at = new Date(2026, 11, 6, 18, 0).getTime();
  const source = "Journal/2026-12-06.md";
  const destination = "Agent Deck/工作日志/2026-12-06.md";
  const annotated = diary.replace("核对订单", "核对订单 ^inline-id")
    .replace("发现两处异常", "发现两处异常 [[订单#^manual-anchor|订单记录]] [[#^local-anchor|本地记录]] ^ad-outcome");
  const files = new Map([[source, annotated]]);
  const folders = new Set();
  const runs = [];
  const vault = {
    getAbstractFileByPath: (path) => files.has(path) ? { path, extension: "md" } : folders.has(path) ? { path, children: [] } : null,
    createFolder: async (path) => folders.add(path),
    create: async (path, text) => { files.set(path, text); return { path, extension: "md" }; },
    process: async (file, fn) => { files.set(file.path, fn(files.get(file.path))); },
  };
  const plugin = {
    app: { vault }, settings: { journalFolder: "Journal", journalFormat: "YYYY-MM-DD", dailyWorklog: { provider: "claude" } },
    readNote: async (path) => files.get(path),
  };
  const runModel = async (prompt, cfg) => {
    runs.push(cfg.autoLogProvider);
    const items = JSON.parse(prompt.split("\n").at(-1));
    assert.ok(!/\^[a-z0-9-]+|ad-turn/.test(prompt));
    assert.ok(prompt.includes("[[订单|订单记录]] 本地记录"));
    return JSON.stringify(items.map(({ i }) => ({ i, summary: "摘要 ^model-id" })));
  };
  await updateDailyWorklog(plugin, { now: at, runModel });
  assert.match(files.get(destination), /generated_by: agent-deck/);
  assert.match(files.get(destination), /摘要/);
  assert.doesNotMatch(files.get(destination), /\^[a-z0-9-]+/);
  assert.equal(files.get(source), annotated);
  await updateDailyWorklog(plugin, { now: at, runModel });
  assert.deepEqual(runs, ["claude"]);
  files.set(source, "---\nprivate: true\n---\n" + diary);
  await assert.rejects(updateDailyWorklog(plugin, { now: at, runModel }));
  assert.deepEqual(runs, ["claude"]);
});
