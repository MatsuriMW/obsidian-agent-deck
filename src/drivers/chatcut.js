// ChatCut vertical driver (plaintext desktop project chats + isolated ACP token transcripts).

import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildChatCutConversation,
  chatCutDataDir,
  chatCutProjectsDir,
  discoverChatCutSessions,
  discoverChatCutSessionsAsync,
  parseChatCutRaw,
} from "../adapters/chatcut-sessions.js";
import { createJsonlDriver } from "./driver-contract.js";

function toChatCutResult(res) {
  return { sessions: Array.isArray(res?.sessions) ? res.sessions : [] };
}

export const chatcutDriver = createJsonlDriver({
  id: "chatcut",
  meta: AGENTS.chatcut,
  capabilities: getAgentCapability("chatcut"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: [],
      binPaths: [],
      apps: platform === "win32" ? ["ChatCut/ChatCut.exe"] : ["ChatCut.app"],
      dataPaths: [
        chatCutProjectsDir(homeDir, platform, env),
        chatCutDataDir(homeDir, platform, env),
      ],
    }),
  },
  discovery: {
    dataDirs: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => [
      chatCutProjectsDir(homeDir, platform, env),
    ],
    discover: (opts = {}) => toChatCutResult(discoverChatCutSessions(opts)),
    discoverAsync: async (opts = {}) => toChatCutResult(await discoverChatCutSessionsAsync(opts)),
  },
  parser: {
    parseSession: (rawInput) => parseChatCutRaw(rawInput),
  },
  conversation: {
    takesFilePath: true,
    fromSource: (source) => buildChatCutConversation(source),
  },
});
