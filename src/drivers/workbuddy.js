// WorkBuddy / CodeBuddy vertical driver (JSONL + CodeBuddy CLI ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { ingestWorkbuddyLine } from "../tracking/agent-ingestors.js";
import { createAcpDriver, createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
  parseStandardJsonlConversation,
} from "./jsonl-helpers.js";

function workbuddySessionDirs({ homeDir = os.homedir() } = {}) {
  return [
    path.join(homeDir, ".workbuddy", "projects"),
    path.join(homeDir, ".codebuddy", "projects"),
  ];
}

const caps = getAgentCapability("workbuddy");

export const workbuddyDriver = createAcpDriver(createJsonlDriver({
  id: "workbuddy",
  meta: AGENTS.workbuddy,
  capabilities: caps,
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform } = {}) => ({
      binNames: ["codebuddy"],
      binPaths: [
        path.join(homeDir, ".local", "bin", "codebuddy"),
        path.join(homeDir, ".npm-global", "bin", "codebuddy"),
      ],
      apps: platform === "win32"
        ? ["WorkBuddy/WorkBuddy.exe", "WorkBuddy AI/WorkBuddy AI.exe", "CodeBuddy/CodeBuddy.exe"]
        : ["WorkBuddy.app", "WorkBuddy AI.app"],
      dataPaths: [path.join(homeDir, ".workbuddy"), path.join(homeDir, ".codebuddy")],
    }),
  },
  discovery: {
    dataDirs: (opts = {}) => workbuddySessionDirs(opts),
    discover: (opts = {}) => discoverJsonlFiles(workbuddySessionDirs(opts), { depth: 5 }),
    discoverAsync: (opts = {}) => discoverJsonlFilesAsync(workbuddySessionDirs(opts), { depth: 5 }),
  },
  stream: {
    roots: workbuddySessionDirs,
    walkDepth: 5,
  },
  parser: {
    parseSession: makeJsonlParser("workbuddy", ingestWorkbuddyLine),
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("workbuddy", source),
  },
}), {
  args: caps.acpArgs,
  defaultModel: caps.acpDefaultModel,
  autoApprove: caps.acpAutoApprove !== false,
  continueInApp: Boolean(caps.continueInApp),
});
