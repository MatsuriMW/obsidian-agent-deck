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
  fs.mkdirSync(path.join(tmpMcpDir, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  const mcpMod = await import(pathToFileURL(path.join(root, "scripts/memory-mcp.mjs")).href);
  const srv = mcpMod.createMcpServer({ vault: tmpMcpDir, allowWrite: true });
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
