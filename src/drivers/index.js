// Registered vertical agent drivers (all 22 built-in agents in AGENT_ORDER).

import { driverRegistryMap, registerDriver } from "./driver-contract.js";
import { claudeDriver } from "./claude.js";
import { codexDriver } from "./codex.js";
import { workbuddyDriver } from "./workbuddy.js";
import { dshDriver } from "./dsh.js";
import { antigravityDriver } from "./antigravity.js";
import { opencodeDriver } from "./opencode.js";
import { qoderDriver } from "./qoder.js";
import { hermesDriver } from "./hermes.js";
import { minimaxDriver } from "./minimax.js";
import { qwenworkDriver } from "./qwenwork.js";
import { teleagentDriver } from "./teleagent.js";
import { cursorDriver } from "./cursor.js";
import { traeDriver } from "./trae.js";
import { grokbotDriver } from "./grokbot.js";
import { t3codeDriver } from "./t3code.js";
import { cindyDriver } from "./cindy.js";
import { orcaDriver } from "./orca.js";
import { museDriver } from "./muse.js";
import { kimicodeDriver } from "./kimicode.js";
import { doubaoworkDriver } from "./doubaowork.js";
import { geminiDriver } from "./gemini.js";
import { chatcutDriver } from "./chatcut.js";

for (const driver of [
  claudeDriver,
  codexDriver,
  workbuddyDriver,
  dshDriver,
  antigravityDriver,
  opencodeDriver,
  qoderDriver,
  hermesDriver,
  minimaxDriver,
  qwenworkDriver,
  teleagentDriver,
  cursorDriver,
  traeDriver,
  grokbotDriver,
  t3codeDriver,
  cindyDriver,
  orcaDriver,
  museDriver,
  kimicodeDriver,
  doubaoworkDriver,
  geminiDriver,
  chatcutDriver,
]) {
  registerDriver(driver);
}

/** Returns registered driver by agent id, or null when not yet migrated. */
export function getDriver(id) {
  return driverRegistryMap().get(String(id || "")) || null;
}

/** Returns all registered vertical drivers in registration order. */
export function listDrivers() {
  return [...driverRegistryMap().values()];
}

/** Returns all registered drivers matching a given source kind ("jsonl" | "sqlite" | "hook"). */
export function listDriversByKind(kind) {
  return listDrivers().filter((d) => d.kind === kind);
}

/** Returns all registered drivers declaring a SQLite database discovery table. */
export function listSqliteDrivers() {
  return listDrivers().filter((d) => typeof d.sqlite?.dbPaths === "function");
}

/** Returns all registered drivers declaring incremental JSONL / Hook stream roots. */
export function listStreamRootDrivers() {
  return listDrivers().filter((d) => typeof d.stream?.roots === "function");
}

/** Returns all registered drivers declaring non-streaming batch session scanners. */
export function listSessionBatchDrivers() {
  return listDrivers().filter((d) => typeof d.sessionBatch?.scan === "function");
}

/** Returns all registered drivers declaring post-scan metadata hooks. */
export function listPostScanDrivers() {
  return listDrivers().filter((d) => typeof d.postScan === "function");
}

/** Returns all registered drivers declaring local client project-folder discovery. */
export function listProjectDrivers() {
  return listDrivers().filter((d) => typeof d.projects?.discover === "function");
}

/** Returns all registered Hook-backed IDE drivers. */
export function listHookDrivers() {
  return listDriversByKind("hook");
}

/** Checks whether an agent id has a registered vertical driver. */
export function hasDriver(id) {
  return driverRegistryMap().has(String(id || ""));
}
