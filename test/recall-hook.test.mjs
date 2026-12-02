import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DSH_HOOK_INJECT,
  DSH_HOOK_SOURCE_KIND,
  DSH_RECALL_HOOK_ID,
  applyDshRecallHook,
  inferProjectFromCwd,
  loadHookState,
  runPromptRecall,
  runSessionStartRecall,
} from "../src/context-core/recall-hook.js";
import {
  installMcpClient,
  installRecallHook,
  listRecallHookClients,
  readDshCordisServer,
  uninstallRecallHook,
} from "../src/context-core/mcp-clients.js";
import { run as runCli } from "../src/context-core/cli.js";

function setupHookVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-v-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-h-"));
  const codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-code-"));
  const vault = path.join(root, "vault");
  const subRepo = path.join(codeRepo, "agent-deck", "packages", "core");
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Concepts"), { recursive: true });
  fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
  fs.mkdirSync(subRepo, { recursive: true });

  fs.writeFileSync(
    path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"),
    JSON.stringify({
      settings: {
        dream: { dir: "Agent Deck/记忆" },
        projectFolders: {
          rootRepo: codeRepo,
          "agent-deck": path.join(codeRepo, "agent-deck"),
        },
      },
    }),
  );

  const today = new Date().toISOString().slice(0, 10);
  const oldDate = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const memDir = path.join(vault, "Agent Deck", "记忆");
  fs.writeFileSync(
    path.join(memDir, "always-pref.md"),
    [
      "---",
      "id: m-prof",
      'title: "所有技术方案先给结论再展开实现细节"',
      "kind: preference",
      "type: 偏好",
      "state: 有效",
      "status: active",
      "verified: true",
      "always_inject: true",
      `date: ${today}`,
      "---",
      "",
      "所有技术方案先给结论再展开实现细节",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "recent-deploy.md"),
    [
      "---",
      "id: m-deploy",
      'title: "agent-deck 发布前必须执行完整门禁与真实构建"',
      "kind: lesson",
      "type: 项目经验",
      "state: 有效",
      "status: active",
      "verified: true",
      'project: "agent-deck"',
      `date: ${today}`,
      "---",
      "",
      "agent-deck 发布前必须执行完整门禁与真实构建",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "dividend-rule.md"),
    [
      "---",
      "id: m-div",
      'title: "红利股只在高股息低估值时分批配置"',
      "kind: decision",
      "type: 决策",
      "state: 有效",
      "status: active",
      "verified: true",
      "concepts:",
      '  - "[[红利股]]"',
      `date: ${oldDate}`,
      "sources:",
      '  - "[[日记/2026_11_20#^mem-div1]]（用户日志，第 1—1 行）；原文：红利股只买低估值"',
      "---",
      "",
      "红利股只在高股息低估值时分批配置",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "private-secret.md"),
    [
      "---",
      "id: m-priv",
      'title: "sk-secret-do-not-leak"',
      "kind: fact",
      "state: 有效",
      "verified: true",
      "always_inject: true",
      "private: true",
      `date: ${today}`,
      "---",
      "",
      "sk-secret-do-not-leak",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(vault, "Concepts", "红利股.md"), "---\naliases:\n  - 老登股\n---\n\n概念卡。\n");
  fs.writeFileSync(path.join(vault, "日记", "2026_11_20.md"), "- 红利股只买低估值 ^mem-div1\n");

  const queryScript = path.join(home, "memory-query.mjs");
  const mcpScript = path.join(home, "memory-mcp.mjs");
  fs.writeFileSync(queryScript, "export const name = 'agent-deck-memory-hook';\n");
  fs.writeFileSync(mcpScript, "console.log('stub mcp');\n");

  return {
    root,
    home,
    codeRepo,
    subRepo,
    vault,
    queryScript,
    mcpScript,
    stateDir: path.join(home, ".agent-deck", "hook-state"),
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(codeRepo, { recursive: true, force: true });
    },
  };
}

test("recall-hook: inferProjectFromCwd 最长路径匹配与 vault 根识别", () => {
  const env = setupHookVault();
  try {
    assert.deepEqual(inferProjectFromCwd(env.vault, env.subRepo), {
      projectName: "agent-deck",
      isCodeProject: true,
    });
    assert.deepEqual(inferProjectFromCwd(env.vault, env.vault), {
      projectName: "",
      isCodeProject: false,
    });
    assert.deepEqual(inferProjectFromCwd(env.vault, ""), {
      projectName: "",
      isCodeProject: null,
    });
  } finally {
    env.cleanup();
  }
});

test("recall-hook: session-start 画像注入 + prompt-recall 别名召回、跨轮去重、静默过滤与 fail-open", () => {
  const env = setupHookVault();
  try {
    const start = runSessionStartRecall({
      vault: env.vault,
      cwd: env.subRepo,
      sessionId: "sess-p1-1",
      stateDir: env.stateDir,
    });
    assert.equal(start.injected, true);
    assert.equal(start.projectName, "agent-deck");
    assert.match(start.text, /常驻个人画像与偏好/);
    assert.match(start.text, /先给结论/);
    assert.match(start.text, /近期活跃上下文/);
    assert.ok(!start.text.includes("sk-secret-do-not-leak"), "private 记忆绝不注入");

    const saved = loadHookState("sess-p1-1", { stateDir: env.stateDir });
    assert.equal(saved.profileSent, true);
    assert.ok(saved.injectedIds.includes("m-prof"));

    // 短指令与 / 命令静默跳过
    const shortSkip = runPromptRecall({
      vault: env.vault,
      cwd: env.subRepo,
      sessionId: "sess-p1-1",
      prompt: "ok",
      stateDir: env.stateDir,
    });
    assert.equal(shortSkip.injected, false);
    const cmdSkip = runPromptRecall({
      vault: env.vault,
      cwd: env.subRepo,
      sessionId: "sess-p1-1",
      prompt: "/compact please summarize the thread",
      stateDir: env.stateDir,
    });
    assert.equal(cmdSkip.injected, false);

    // 别名召回 Top 3（在个人笔记库目录 cwd 下放行个人投资决策）
    const hit1 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: "sess-p1-1",
      prompt: "请分析一下今年老登股的仓位配置策略",
      stateDir: env.stateDir,
    });
    assert.equal(hit1.injected, true);
    assert.equal(hit1.mode, "recall");
    assert.ok(hit1.memoryIds.includes("m-div"));
    assert.match(hit1.text, /红利股只在高股息低估值时分批配置/);

    // 同一 session 再问同主题，已注入 ID 自动去重
    const hit2 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: "sess-p1-1",
      prompt: "老登股和高股息低估值还有什么配置原则",
      stateDir: env.stateDir,
    });
    assert.ok(!hit2.memoryIds.includes("m-div"), "同一会话已注入记忆不得重复召回");

    // 首次未命中且未下发过画像时给出 1 次轻量 MCP 发现提示
    const emptySess = "sess-empty-disc";
    const disc1 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: emptySess,
      prompt: "量子力学拓扑绝缘体能带计算有哪些常见假设",
      stateDir: env.stateDir,
    });
    assert.equal(disc1.injected, true);
    assert.equal(disc1.mode, "discovery");
    assert.match(disc1.text, /agent-deck-memory/);

    const disc2 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: emptySess,
      prompt: "再补充解释量子力学拓扑绝缘体的表面态特征",
      stateDir: env.stateDir,
    });
    assert.equal(disc2.injected, false, "discovery 提示每会话只出现 1 次");

    // 不存在 vault 时 fail-open
    const missing = runSessionStartRecall({ vault: path.join(env.root, "missing-vault") });
    assert.equal(missing.injected, false);
    assert.equal(missing.text, "");
  } finally {
    env.cleanup();
  }
});

test("recall-hook: applyDshRecallHook Cordis pre-step 生命周期（step===1、子代理跳过、多轮去重、reject 透传）", async () => {
  const env = setupHookVault();
  try {
    let handler = null;
    const mockCtx = {
      workingDirectory: { ensure: async () => env.vault },
      on(ev, fn) {
        if (ev === "agent/pre-step") handler = fn;
      },
    };
    assert.equal(DSH_HOOK_INJECT.agents.required, false);
    applyDshRecallHook(mockCtx, { vaultPath: env.vault, stateDir: env.stateDir });
    assert.equal(typeof handler, "function");

    const baseAgent = { session: { id: "dsh-sess-1", header: { id: "dsh-sess-1" } } };
    const userMsg1 = { role: "user", content: [{ type: "text", text: "请分析今年老登股的配置逻辑" }], source: { kind: "user" } };

    // Turn 1, step 1 -> 注入画像 + 老登股召回（frozen, source.kind = agent-deck-memory）
    const d1 = await handler(
      { agent: baseAgent, step: 1, messages: [userMsg1] },
      async () => ({ kind: "proceed", messages: [userMsg1] }),
    );
    assert.equal(d1.messages.length, 2);
    const inj1 = d1.messages[1];
    assert.equal(Object.isFrozen(inj1), true);
    assert.equal(inj1.source.kind, DSH_HOOK_SOURCE_KIND);
    assert.match(inj1.content[0].text, /先给结论/);
    assert.match(inj1.content[0].text, /红利股只在高股息低估值时分批配置/);

    // 同一轮重试（最新 user 之后已有注入块）-> 不重复追加
    const d1Retry = await handler(
      { agent: baseAgent, step: 1, messages: d1.messages },
      async () => ({ kind: "proceed", messages: d1.messages }),
    );
    assert.equal(d1Retry.messages.length, 2);

    // step !== 1 -> 跳过
    const dStep2 = await handler(
      { agent: baseAgent, step: 2, messages: [userMsg1] },
      async () => ({ kind: "proceed", messages: [userMsg1] }),
    );
    assert.equal(dStep2.messages.length, 1);

    // subagent -> 跳过
    const dSub = await handler(
      { agent: { session: { id: "sub-1", header: { parentSession: "dsh-sess-1", delegationDepth: 1 } } }, step: 1, messages: [userMsg1] },
      async () => ({ kind: "proceed", messages: [userMsg1] }),
    );
    assert.equal(dSub.messages.length, 1);

    // rejected -> 原样透传
    const dRej = await handler(
      { agent: baseAgent, step: 1, messages: [userMsg1] },
      async () => ({ kind: "reject", reason: "blocked" }),
    );
    assert.equal(dRej.kind, "reject");

    // Turn 2: 历史中保留了 Turn 1 的 agent-deck-memory，但出现新的用户提问 -> 允许在新提问后再注入未命中的新记忆，且不重发 m-prof / m-div
    const userMsg2 = { role: "user", content: [{ type: "text", text: "关于之前那个问题，继续用刚才的思路核查一下老登股吗？" }], source: { kind: "user" } };
    const d2 = await handler(
      { agent: baseAgent, step: 1, messages: [userMsg1, inj1, userMsg2] },
      async () => ({ kind: "proceed", messages: [userMsg1, inj1, userMsg2] }),
    );
    if (d2.messages.length > 3) {
      const inj2Text = d2.messages[3].content[0].text;
      assert.ok(!inj2Text.includes("常驻个人画像与偏好"), "Turn 2 不得重复发送常驻画像");
      assert.ok(!inj2Text.includes("红利股只在高股息低估值时分批配置"), "Turn 2 不得重复召回已注入的 m-div");
    }
  } finally {
    env.cleanup();
  }
});

test("recall-hook: 仅向 DeepSeek Harness 开放安装与卸载（保留现有 MCP/插件并拒绝其他 Agent）", () => {
  const env = setupHookVault();
  try {
    const desktopYaml = path.join(env.home, ".dsh", "profiles", "desktop", "cordis.patch.yml");
    const acpYaml = path.join(env.home, ".dsh", "profiles", "acp", "cordis.patch.yml");
    fs.mkdirSync(path.dirname(desktopYaml), { recursive: true });
    fs.mkdirSync(path.dirname(acpYaml), { recursive: true });
    fs.writeFileSync(
      desktopYaml,
      "- insert:\n    - id: other-plugin\n      name: \"@example/other\"\n",
    );
    fs.writeFileSync(acpYaml, "[]\n");

    const before = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.deepEqual(before.map((c) => c.id), ["dsh-desktop", "dsh-acp"]);
    assert.equal(before[0].status, "not-installed");

    // 显式安装 DSH MCP + Hook，校验共存与备份
    installMcpClient("dsh-desktop", { vaultPath: env.vault, mcpScript: env.mcpScript, homeDir: env.home });
    const inst = installRecallHook("dsh-desktop", { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.equal(inst.ok, true);
    installRecallHook("dsh-acp", { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });

    assert.equal(fs.existsSync(`${desktopYaml}.agent-deck.bak`), true);
    const desktopContent = fs.readFileSync(desktopYaml, "utf8");
    assert.match(desktopContent, /id: other-plugin/);
    assert.match(desktopContent, /id: mcp-agent-deck-memory/);
    assert.match(desktopContent, new RegExp(`id: ${DSH_RECALL_HOOK_ID}`));
    assert.equal(readDshCordisServer(desktopContent).found, true);

    const mid = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.equal(mid.every((c) => c.status === "connected"), true);

    // 默认 configDir（"" 与 ".obsidian"）互认一致；非默认（".outline-journal"）仍严格区分
    const midObs = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, configDir: ".obsidian", homeDir: env.home });
    assert.equal(midObs.every((c) => c.status === "connected"), true);
    const midOutline = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, configDir: ".outline-journal", homeDir: env.home });
    assert.equal(midOutline.every((c) => c.status === "outdated"), true);

    // 拒绝非 DSH 客户端
    for (const blocked of ["claude-code", "cursor", "codex", "antigravity", "gemini-cli", "opencode"]) {
      assert.throws(
        () => installRecallHook(blocked, { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home }),
        /仅支持 DeepSeek Harness/,
      );
      assert.throws(
        () => uninstallRecallHook(blocked, { homeDir: env.home }),
        /仅支持 DeepSeek Harness/,
      );
    }

    // 卸载 desktop 后仍保留 sibling 与 MCP；卸载 acp 后清理空的 - insert: 包装恢复 []
    const unDesktop = uninstallRecallHook("dsh-desktop", { homeDir: env.home });
    assert.equal(unDesktop.removed, true);
    const afterDesktop = fs.readFileSync(desktopYaml, "utf8");
    assert.match(afterDesktop, /id: other-plugin/);
    assert.match(afterDesktop, /id: mcp-agent-deck-memory/);
    assert.doesNotMatch(afterDesktop, new RegExp(`id: ${DSH_RECALL_HOOK_ID}`));

    const unAcp = uninstallRecallHook("dsh-acp", { homeDir: env.home });
    assert.equal(unAcp.removed, true);
    assert.equal(fs.readFileSync(acpYaml, "utf8").trim(), "[]");

    // CLI hook 命令往返
    const cliProf = runCli(["hook", "session-start", "--cwd", env.subRepo, "--session", "cli-s1", "--json", "--state-dir", env.stateDir, "--vault", env.vault]);
    assert.equal(cliProf.code, 0);
    assert.equal(JSON.parse(cliProf.out).injected, true);
    const cliRec = runCli(["hook", "prompt-recall", "--cwd", env.vault, "--session", "cli-s1", "--prompt", "请帮忙看看今年老登股仓位配置逻辑", "--state-dir", env.stateDir, "--vault", env.vault]);
    assert.equal(cliRec.code, 0);
    assert.match(cliRec.out, /红利股只在高股息低估值时分批配置/);

    // CLI hook-status / hook-install 拒绝非 DSH
    const badCli = runCli(["hook-install", "claude-code", "--vault", env.vault]);
    assert.equal(badCli.code, 1);
    assert.match(badCli.out, /DeepSeek Harness/);
  } finally {
    env.cleanup();
  }
});

test("recall-hook: CLI 带 --cwd/--session/--prompt 参数时即使 stdin 管道未关闭也立即退出不阻塞", async () => {
  const env = setupHookVault();
  try {
    const cliScript = path.resolve("scripts/memory-query.mjs");
    const res = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [cliScript, "hook", "prompt-recall", "--cwd", env.vault, "--session", "open-stdin", "--prompt", "请帮忙看看今年老登股仓位配置逻辑", "--json", "--state-dir", env.stateDir, "--vault", env.vault],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("memory-query.mjs hook hung on open stdin pipe"));
      }, 5000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
      // Intentionally keep child.stdin open until child exits.
    });
    assert.equal(res.code, 0, res.err);
    const parsed = JSON.parse(res.out);
    assert.equal(parsed.injected, true);
    assert.match(parsed.text, /红利股只在高股息低估值时分批配置/);
  } finally {
    env.cleanup();
  }
});
