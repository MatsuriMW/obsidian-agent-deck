#!/usr/bin/env node
// Production deploy & asset integrity gate:
// 1) manifest.json / package.json / versions.json alignment
// 2) build artifact presence & bundle size budget
// 3) external Vault script ASSET_VERSION alignment

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_MAIN_BYTES = 4.2 * 1024 * 1024;
const MAX_CSS_BYTES = 512 * 1024;

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

const pkg = readJson("package.json");
const manifest = readJson("manifest.json");
const versions = readJson("versions.json");

const errors = [];

if (pkg.version !== manifest.version) {
  errors.push(`version mismatch: package.json=${pkg.version} vs manifest.json=${manifest.version}`);
}
if (!Object.hasOwn(versions, manifest.version)) {
  errors.push(`versions.json missing entry for ${manifest.version}`);
}

for (const [file, maxBytes] of [["main.js", MAX_MAIN_BYTES], ["styles.css", MAX_CSS_BYTES]]) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) {
    errors.push(`missing build artifact: ${file}`);
    continue;
  }
  const size = fs.statSync(p).size;
  if (size === 0 || size > maxBytes) {
    errors.push(`artifact ${file} out of budget: ${size} bytes (max ${maxBytes})`);
  }
}

const constantsText = fs.readFileSync(path.join(root, "src/constants.js"), "utf8");
const mqText = fs.readFileSync(path.join(root, "scripts/memory-query.mjs"), "utf8");
const mcpText = fs.readFileSync(path.join(root, "scripts/memory-mcp.mjs"), "utf8");
const cVer = /MEMORY_QUERY_ASSET_VERSION\s*=\s*(\d+)/.exec(constantsText)?.[1];
const mVer = /export\s+const\s+ASSET_VERSION\s*=\s*(\d+)/.exec(mqText)?.[1];
const cMcpVer = /MEMORY_MCP_ASSET_VERSION\s*=\s*(\d+)/.exec(constantsText)?.[1];
const mMcpVer = /export\s+const\s+ASSET_VERSION\s*=\s*(\d+)/.exec(mcpText)?.[1];
if (!cVer || !mVer || cVer !== mVer) {
  errors.push(`memory-query asset version drift: constants=${cVer || "missing"} vs script=${mVer || "missing"}`);
}
if (!cMcpVer || !mMcpVer || cMcpVer !== mMcpVer) {
  errors.push(`memory-mcp asset version drift: constants=${cMcpVer || "missing"} vs script=${mMcpVer || "missing"}`);
}
let tmpMcpDir = "";
try {
  tmpMcpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-check-deploy-mcp-"));
  const traceDir = path.join(tmpMcpDir, "traces");
  const indexDir = path.join(tmpMcpDir, "index");
  const memDir = path.join(tmpMcpDir, "Agent Deck", "记忆");
  fs.mkdirSync(path.join(tmpMcpDir, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  fs.mkdirSync(memDir, { recursive: true });
  fs.mkdirSync(path.join(tmpMcpDir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(tmpMcpDir, "notes", "secret_deploy_title.md"), "- TODO deploy secret ^t1\n");
  fs.writeFileSync(path.join(memDir, "2026-12-20-deploy-check.md"), [
    "---",
    "id: m-deploy-01",
    "kind: fact",
    "status: active",
    "date: 2026-12-20",
    "verified: [user]",
    "---",
    "部署门禁校验记忆条目。",
    "",
  ].join("\n"));
  const mcpMod = await import(pathToFileURL(path.join(root, "scripts/memory-mcp.mjs")).href);
  const srv = mcpMod.createMcpServer({ vault: tmpMcpDir, allowWrite: true, traceDir, indexDir });
  const initRes = srv.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", clientInfo: { name: "check-deploy", version: "1" }, capabilities: {} },
  });
  const srvVer = String(initRes?.result?.serverInfo?.version || "");
  if (srvVer !== String(cMcpVer)) {
    errors.push(`memory-mcp serverInfo.version drift: initialize=${srvVer || "missing"} vs constants=${cMcpVer}`);
  }
  const instructions = String(initRes?.result?.instructions || "").trim();
  if (!instructions || instructions.length > 300) {
    errors.push(`memory-mcp initialize.result.instructions invalid length: ${instructions.length} (expected 1..300)`);
  }
  const listRes = srv.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  const tools = Array.isArray(listRes?.result?.tools) ? listRes.result.tools : [];
  if (tools.length !== 8) {
    errors.push(`memory-mcp tools/list count drift: got ${tools.length} (expected 8 with --allow-write)`);
  }
  const roTools = tools.filter((tool) => tool?.annotations?.readOnlyHint === true);
  const rwTools = tools.filter((tool) => tool?.annotations?.readOnlyHint === false).map((tool) => tool.name).sort();
  if (roTools.length !== 6) {
    errors.push(`memory-mcp readOnlyHint count drift: got ${roTools.length} (expected 6)`);
  }
  if (rwTools.join(",") !== "memory_propose,task_checkpoint") {
    errors.push(`memory-mcp write tool set drift: got [${rwTools.join(",")}] (expected [memory_propose,task_checkpoint])`);
  }
  const searchRes = srv.handleRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "memory_search", arguments: { query: "部署门禁校验" } },
  });
  const searchText = String(searchRes?.result?.content?.[0]?.text || "");
  const idMatch = /ID：(m-deploy-01)/.exec(searchText);
  if (!idMatch) {
    errors.push("memory-mcp memory_search failed to expose ID：m-deploy-01 for memory_inspect chaining");
  } else {
    const inspectRes = srv.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: idMatch[1] } },
    });
    const inspectText = String(inspectRes?.result?.content?.[0]?.text || "");
    if (inspectRes?.result?.isError || !inspectText.includes("部署门禁校验记忆条目")) {
      errors.push(`memory-mcp memory_inspect chain failed for ${idMatch[1]}`);
    }
  }
  srv.handleRequest({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: {
      name: "task_checkpoint",
      arguments: {
        task_ref: "[[notes/secret_deploy_title#^t1]]",
        agent: "check-deploy",
        expected_revision: 0,
        idempotency_key: "deploy-k1",
        summary: "deploy isolation probe",
      },
    },
  });
  const sharedRes = srv.handleRequest({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      name: "context_brief",
      arguments: {
        scope: "shared",
        task_ref: "[[notes/secret_deploy_title#^t1]]",
        query: "RAW_SECRET_DEPLOY_QUERY_999",
      },
    },
  });
  const sharedText = String(sharedRes?.result?.content?.[0]?.text || "");
  if (sharedText.includes("secret_deploy_title") || sharedText.includes("deploy isolation probe")) {
    errors.push("memory-mcp context_brief shared scope leaked local task handoff");
  }
  const traceFiles = fs.existsSync(traceDir) ? fs.readdirSync(traceDir).filter((f) => f.startsWith("mcp-") && f.endsWith(".jsonl")) : [];
  const traceRaw = traceFiles.map((f) => fs.readFileSync(path.join(traceDir, f), "utf8")).join("\n");
  if (traceRaw.includes("RAW_SECRET_DEPLOY_QUERY_999") || traceRaw.includes("secret_deploy_title")) {
    errors.push("memory-mcp telemetry leaked raw query or raw task_ref title");
  }
} catch (error) {
  errors.push(`memory-mcp contract check failed: ${error?.message || error}`);
} finally {
  if (tmpMcpDir) fs.rmSync(tmpMcpDir, { recursive: true, force: true });
}

// Obsidian installs only main.js, manifest.json and styles.css from a release.
try {
  const main = fs.readFileSync(path.join(root, "main.js"), "utf8");
  const embeddedMatches = [];
  for (const match of main.matchAll(/"(H4sI[A-Za-z0-9+/=]{1000,})"/g)) {
    let parsed;
    try {
      parsed = JSON.parse(gunzipSync(Buffer.from(match[1], "base64")).toString("utf8"));
    } catch {
      continue; // Skip other gzipped embedded assets (locales, worker, swift).
    }
    if (
      Array.isArray(parsed)
      && parsed.length === 2
      && typeof parsed[0] === "string"
      && typeof parsed[1] === "string"
      && parsed[0].startsWith("#!/usr/bin/env node")
      && parsed[1].startsWith("#!/usr/bin/env node")
    ) {
      embeddedMatches.push(parsed);
    }
  }
  if (embeddedMatches.length === 0) throw new Error("embedded payload missing");
  if (embeddedMatches.length > 1) throw new Error(`duplicate embedded payload (${embeddedMatches.length})`);
  const [query, mcp] = embeddedMatches[0];
  if (query !== mqText || mcp !== mcpText) throw new Error("embedded and standalone scripts differ");
} catch (error) {
  errors.push(`public install memory scripts: ${error.message}`);
}

if (errors.length) {
  console.error("DEPLOY CHECK FAILED:\n  - " + errors.join("\n  - "));
  process.exit(1);
}

const mainKB = (fs.statSync(path.join(root, "main.js")).size / 1024).toFixed(1);
const cssKB = (fs.statSync(path.join(root, "styles.css")).size / 1024).toFixed(1);
console.log(`PASS deploy check: v${manifest.version}, main.js=${mainKB}KB, styles.css=${cssKB}KB, memory-query ASSET_VERSION=${mVer}, memory-mcp ASSET_VERSION=${mMcpVer}`);
