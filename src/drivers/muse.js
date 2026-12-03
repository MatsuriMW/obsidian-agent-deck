// Muse vertical driver (ConversationCache JSON).

import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildMuseConversation,
  discoverMuseConversations,
  museCacheDir,
  museDataDirs,
  parseMuseConversation,
} from "../adapters/muse-sessions.js";
import { createJsonlDriver } from "./driver-contract.js";

function toMuseResult(res) {
  return { sessions: Array.isArray(res?.conversations) ? res.conversations : [] };
}

export const museDriver = createJsonlDriver({
  id: "muse",
  meta: AGENTS.muse,
  capabilities: getAgentCapability("muse"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: [],
      binPaths: [],
      apps: platform === "win32" ? [] : ["Muse.app"],
      dataPaths: museDataDirs(homeDir, platform, env),
    }),
  },
  discovery: {
    dataDirs: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => [
      museCacheDir(homeDir, platform, env),
    ],
    discover: (opts = {}) => toMuseResult(discoverMuseConversations(opts)),
    discoverAsync: async (opts = {}) => toMuseResult(discoverMuseConversations(opts)),
  },
  parser: {
    parseSession: (rawText, meta = {}) => {
      const parsed = parseMuseConversation(rawText, meta);
      return { entries: Array.isArray(parsed?.entries) ? parsed.entries : [], usages: [] };
    },
  },
  conversation: {
    fromSource: (source) => buildMuseConversation(source),
  },
});
