// DeepSeek Harness (DSH) vertical driver (zstd JSONL + ACP).

import fs from "fs";
import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { ingestDshLine } from "../tracking/agent-ingestors.js";
import { stripBom } from "../infra/platform.js";
import { createAcpDriver, createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
  parseStandardJsonlConversation,
} from "./jsonl-helpers.js";

const caps = getAgentCapability("dsh");

function dshSessionDirs({ homeDir = os.homedir() } = {}) {
  return [path.join(homeDir, ".dsh", "sessions")];
}

/** Discover user-added workspaces from DeepSeek Harness `workspace.json`, excluding defaultWorkspaceId. */
export async function discoverDshProjects({ homeDir = os.homedir() } = {}) {
  const file = path.join(homeDir, ".dsh", "storages", "workspace.json");
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(stripBom(await fs.promises.readFile(file, "utf8")));
    const defaultId = String(parsed?.global?.defaultWorkspaceId || "");
    const workspaces = parsed?.tables?.workspaces && typeof parsed.tables.workspaces === "object"
      ? parsed.tables.workspaces
      : {};
    const ids = Array.isArray(parsed?.global?.workspaceIds) && parsed.global.workspaceIds.length
      ? parsed.global.workspaceIds
      : Object.keys(workspaces);
    const out = [];
    for (const id of ids) {
      if (!id || id === defaultId) continue;
      const ws = workspaces[id];
      if (!ws || typeof ws.path !== "string" || !ws.path.trim()) continue;
      out.push({ cwd: ws.path, name: String(ws.title || "").trim(), agent: "dsh" });
    }
    return out;
  } catch {
    return [];
  }
}

export const dshDriver = createAcpDriver(
  createJsonlDriver({
    id: "dsh",
    meta: AGENTS.dsh,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, appDirs = [] } = {}) => ({
        binNames: ["dsh"],
        binPaths: [
          ...appDirs.map((d) => path.join(d, "DeepSeek Harness.app", "Contents", "Resources", "runtime", "cli", "bin", "dsh")),
          path.join(homeDir, ".local", "bin", "dsh"),
          path.join(homeDir, ".npm-global", "bin", "dsh"),
        ],
        apps: platform === "win32" ? ["DeepSeek Harness/DeepSeek Harness.exe"] : ["DeepSeek Harness.app"],
        dataPaths: [path.join(homeDir, ".dsh")],
      }),
    },
    discovery: {
      dataDirs: (opts = {}) => dshSessionDirs(opts),
      discover: (opts = {}) => discoverJsonlFiles(dshSessionDirs(opts), { depth: 4, extensions: [".jsonl", ".zstd", ".zst"] }),
      discoverAsync: (opts = {}) => discoverJsonlFilesAsync(dshSessionDirs(opts), { depth: 4, extensions: [".jsonl", ".zstd", ".zst"] }),
    },
    stream: {
      roots: dshSessionDirs,
      walkDepth: 4,
      detectZstdMagic: true,
    },
    parser: {
      parseSession: makeJsonlParser("dsh", ingestDshLine),
    },
    conversation: {
      fromSource: (source) => parseStandardJsonlConversation("dsh", source),
    },
    projects: {
      discover: discoverDshProjects,
    },
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "dsh-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
