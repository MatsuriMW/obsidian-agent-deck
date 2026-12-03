// Grok Bot vertical driver (sand-client persistence .blob store).

import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildGrokBotConversation,
  discoverGrokBotStorage,
  grokBotDataDir,
  grokBotPersistenceDir,
  parseGrokBotTranscript,
} from "../adapters/grok-bot-sessions.js";
import { createJsonlDriver } from "./driver-contract.js";

function toDiscoverResult(res) {
  return { sessions: Array.isArray(res?.bots) ? res.bots : [] };
}

export const grokbotDriver = createJsonlDriver({
  id: "grokbot",
  meta: AGENTS.grokbot,
  capabilities: getAgentCapability("grokbot"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: [],
      binPaths: [],
      apps: platform === "win32" ? ["Grok Bot/Grok Bot.exe"] : ["Grok Bot.app"],
      dataPaths: [
        grokBotPersistenceDir(homeDir, platform, env),
        grokBotDataDir(homeDir, platform, env),
      ],
    }),
  },
  discovery: {
    dataDirs: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => [
      grokBotPersistenceDir(homeDir, platform, env),
    ],
    discover: (opts = {}) => toDiscoverResult(discoverGrokBotStorage(opts)),
    discoverAsync: async (opts = {}) => toDiscoverResult(discoverGrokBotStorage(opts)),
  },
  parser: {
    parseSession: (rawText, meta = {}) => {
      const parsed = parseGrokBotTranscript(rawText, meta);
      return { entries: Array.isArray(parsed?.entries) ? parsed.entries : [], usages: [] };
    },
  },
  conversation: {
    fromSource: (source) => buildGrokBotConversation(source),
  },
});
