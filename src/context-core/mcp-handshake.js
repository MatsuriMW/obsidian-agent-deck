// Pure Node stdio MCP handshake verifier (`initialize` -> `notifications/initialized` -> `tools/list`).
// Validates MCP v2 contract: instructions, serverInfo.version, tool counts, and readOnlyHint annotations.
// Zero Obsidian / Electron / i18n dependencies.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveNodeBinary } from "../infra/platform.js";
import { mcpSettingsOf } from "./config.js";
import { buildMcpArgs } from "./mcp-formats.js";

const HANDSHAKE_STEP_SCRIPT = `
const fs = require("fs");
const { spawn } = require("child_process");
const cfg = JSON.parse(fs.readFileSync(0, "utf8"));
const supported = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const child = spawn(cfg.bin, cfg.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
let buf = "";
let errBuf = "";
let initDone = false;
let serverVersion = "";
let hasInstructions = false;
let settled = false;
const finish = (res) => {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  try { child.kill(); } catch {}
  process.stdout.write(JSON.stringify(res));
  process.exit(0);
};
const timer = setTimeout(() => {
  finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: initDone ? "tools/list 超时" : "initialize 握手超时" });
}, cfg.timeoutMs);
child.stderr.on("data", (d) => { errBuf += String(d); });
child.on("error", (e) => finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: e && e.message || String(e) }));
child.stdout.on("data", (chunk) => {
  buf += String(chunk);
  for (;;) {
    const nl = buf.indexOf("\\n");
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: "无效 JSON 响应" }); }
    if (msg.id === 1) {
      if (msg.error) return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: msg.error.message || "initialize rejected" });
      const ver = msg.result && msg.result.protocolVersion;
      if (!supported.has(ver) || !msg.result || typeof msg.result.capabilities !== "object") {
        return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: "不支持的 MCP 协议版本：" + String(ver || "") });
      }
      serverVersion = String((msg.result.serverInfo && msg.result.serverInfo.version) || "");
      hasInstructions = typeof msg.result.instructions === "string" && msg.result.instructions.trim().length > 0;
      initDone = true;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
    } else if (msg.id === 2) {
      if (!initDone) return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: "未完成 initialize 即返回 tools/list" });
      if (msg.error) return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: msg.error.message || "tools/list error" });
      const tools = Array.isArray(msg.result && msg.result.tools) ? msg.result.tools : [];
      const toolNames = tools.map((t) => t.name);
      const hasBrief = toolNames.includes("context_brief");
      const hasInspect = toolNames.includes("memory_inspect");
      const hasPropose = toolNames.includes("memory_propose");
      const hasCheckpoint = toolNames.includes("task_checkpoint");
      const hasVaultTools = toolNames.includes("vault_find");
      const wantMode = cfg.toolsMode === "memory-only" ? "memory-only" : "all";
      const expectedCount = wantMode === "memory-only"
        ? (cfg.allowWrite ? 4 : 3)
        : (cfg.allowWrite ? 8 : 6);
      const readOnlySet = new Set(["context_brief", "memory_search", "memory_inspect", "vault_find", "vault_read", "vault_related"]);
      const annotationsOk = tools
        .filter((t) => readOnlySet.has(t.name))
        .every((t) => t.annotations && t.annotations.readOnlyHint === true);
      const okMode = wantMode === "memory-only"
        ? (!hasVaultTools && !hasCheckpoint)
        : (hasVaultTools && (cfg.allowWrite ? hasCheckpoint : !hasCheckpoint));
      const okWrite = cfg.allowWrite ? hasPropose : !hasPropose;
      const ok = hasInstructions && Boolean(serverVersion) && hasBrief && hasInspect && tools.length === expectedCount && okMode && okWrite && annotationsOk;
      try { child.stdin.end(); } catch {}
      return finish({
        ok,
        toolsCount: tools.length,
        toolNames,
        serverVersion,
        hasInstructions,
        error: ok ? "" : "工具契约异常（mode=" + wantMode + ", count=" + tools.length + "/" + expectedCount + ", allowWrite=" + Boolean(cfg.allowWrite) + ", instructions=" + hasInstructions + ", annotationsOk=" + annotationsOk + "）",
      });
    }
  }
});
child.on("close", (code) => {
  if (!settled) finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: errBuf.trim() || ("exit " + code) });
});
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", clientInfo: { name: "agent-deck-check", version: "1" }, capabilities: {} } }) + "\\n");
`;

/**
 * @param {{ mcpScript?: string, vaultPath?: string, allowWrite?: boolean, toolsMode?: string, configDir?: string, indexDir?: string, timeoutMs?: number, nodeBin?: string }} [opts]
 */
export function verifyMcpHandshake({
  mcpScript,
  vaultPath,
  allowWrite = false,
  toolsMode = "",
  configDir = "",
  indexDir = "",
  timeoutMs = 6000,
  nodeBin = "",
} = {}) {
  if (!mcpScript || !fs.existsSync(mcpScript)) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs: 0, error: `找不到 MCP 脚本：${mcpScript || "(未指定)"}` };
  }
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs: 0, error: `找不到 Vault 目录：${vaultPath || "(未指定)"}` };
  }
  const resolved = nodeBin && fs.existsSync(nodeBin) ? nodeBin : resolveNodeBinary();
  let bin = resolved;
  let spawnEnv = process.env;
  if (!bin) {
    if (process.versions?.electron && fs.existsSync(process.execPath)) {
      bin = process.execPath;
      spawnEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    } else {
      bin = "node";
    }
  }
  const wantToolsMode = toolsMode || mcpSettingsOf(vaultPath, { configDir }).toolsMode;
  const args = buildMcpArgs(mcpScript, vaultPath, Boolean(allowWrite), configDir);
  if (indexDir) args.push("--index-dir", path.resolve(indexDir));

  const t0 = Date.now();
  const res = spawnSync(bin, ["-e", HANDSHAKE_STEP_SCRIPT], {
    input: JSON.stringify({ bin, args, allowWrite: Boolean(allowWrite), toolsMode: wantToolsMode, timeoutMs }),
    encoding: "utf8",
    timeout: timeoutMs + 1000,
    env: spawnEnv,
    windowsHide: true,
  });
  const latencyMs = Date.now() - t0;
  if (res.error) return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs, error: res.error.message || String(res.error) };
  if (res.status !== 0 && !String(res.stdout || "").trim()) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs, error: (res.stderr || "").trim() || `exit ${res.status}` };
  }

  try {
    const parsed = JSON.parse(String(res.stdout || "").trim());
    return {
      ok: Boolean(parsed.ok),
      toolsCount: Number(parsed.toolsCount) || 0,
      toolNames: Array.isArray(parsed.toolNames) ? parsed.toolNames : [],
      serverVersion: String(parsed.serverVersion || ""),
      hasInstructions: Boolean(parsed.hasInstructions),
      latencyMs,
      error: parsed.error || "",
    };
  } catch (e) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs, error: `解析 MCP 响应失败：${e?.message || e}` };
  }
}
