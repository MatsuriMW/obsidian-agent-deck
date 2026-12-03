// Kimi Code vertical driver (JSONL + ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildKimiCodeConversation,
  discoverKimiCodeSessions,
  discoverKimiCodeSessionsAsync,
  kimiCodeDataDirs,
  parseKimiCodeSession,
} from "../adapters/kimicode-sessions.js";
import { createAcpDriver, createJsonlDriver } from "./driver-contract.js";

const caps = getAgentCapability("kimicode");

export const kimicodeDriver = createAcpDriver(
  createJsonlDriver({
    id: "kimicode",
    meta: AGENTS.kimicode,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
        binNames: ["kimi", "kimi-code"],
        binPaths: [
          path.join(homeDir, ".local", "bin", "kimi"),
          path.join(homeDir, ".local", "bin", "kimi-code"),
        ],
        apps: platform === "win32" ? ["Kimi Code/Kimi Code.exe"] : ["Kimi Code.app"],
        dataPaths: kimiCodeDataDirs(homeDir, env),
      }),
    },
    discovery: {
      dataDirs: ({ homeDir = os.homedir(), env = process.env } = {}) => kimiCodeDataDirs(homeDir, env),
      discover: (opts = {}) => discoverKimiCodeSessions(opts),
      discoverAsync: (opts = {}) => discoverKimiCodeSessionsAsync(opts),
    },
    parser: {
      parseSession: (rawText, meta, fallback) => parseKimiCodeSession(rawText, meta, fallback),
    },
    conversation: {
      takesFilePath: true,
      fromSource: (source) => buildKimiCodeConversation(source),
    },
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "kimicode-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
