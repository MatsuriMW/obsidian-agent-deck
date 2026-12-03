// Gemini CLI vertical driver (JSON / JSONL chats + ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildGeminiCliConversation,
  discoverGeminiCliSessions,
  discoverGeminiCliSessionsAsync,
  geminiCliHome,
  parseGeminiCliSession,
} from "../adapters/gemini-cli-sessions.js";
import { createAcpDriver, createJsonlDriver } from "./driver-contract.js";

const caps = getAgentCapability("gemini");

function toGeminiResult(res) {
  if (Array.isArray(res)) return { sessions: res };
  return { sessions: Array.isArray(res?.sessions) ? res.sessions : [] };
}

export const geminiDriver = createAcpDriver(
  createJsonlDriver({
    id: "gemini",
    meta: AGENTS.gemini,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), env = process.env } = {}) => ({
        binNames: ["gemini"],
        binPaths: [
          path.join(homeDir, ".local", "bin", "gemini"),
          path.join(homeDir, ".npm-global", "bin", "gemini"),
        ],
        apps: [],
        dataPaths: [
          path.join(geminiCliHome(homeDir, env), "tmp"),
          path.join(geminiCliHome(homeDir, env), "projects.json"),
        ],
      }),
    },
    discovery: {
      dataDirs: ({ homeDir = os.homedir(), env = process.env } = {}) => [
        path.join(geminiCliHome(homeDir, env), "tmp"),
      ],
      discover: (opts = {}) => toGeminiResult(discoverGeminiCliSessions(opts)),
      discoverAsync: async (opts = {}) => toGeminiResult(await discoverGeminiCliSessionsAsync(opts)),
    },
    parser: {
      parseSession: (rawText, meta = {}) => {
        const parsed = parseGeminiCliSession(rawText, meta);
        return {
          entries: Array.isArray(parsed?.entries) ? parsed.entries : [],
          usages: Array.isArray(parsed?.usages) ? parsed.usages : [],
        };
      },
    },
    conversation: {
      takesFilePath: true,
      fromSource: (source) => buildGeminiCliConversation(source),
    },
  }),
  {
    args: caps.acpArgs || ["--acp"],
    defaultModel: caps.acpDefaultModel || "gemini-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
