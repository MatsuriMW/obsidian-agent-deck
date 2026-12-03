// Doubao Work (豆包工作) vertical driver (IndexedDB LevelDB metadata only; never decrypts messages.db).

import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildDoubaoWorkConversation,
  discoverDoubaoWorkConversations,
  discoverDoubaoWorkConversationsAsync,
  doubaoWorkDataDir,
  doubaoWorkIndexedDbDir,
  parseDoubaoWorkBuffer,
} from "../adapters/doubaowork-sessions.js";
import { createJsonlDriver } from "./driver-contract.js";

function toDoubaoResult(res) {
  return { sessions: Array.isArray(res?.conversations) ? res.conversations : [] };
}

export const doubaoworkDriver = createJsonlDriver({
  id: "doubaowork",
  meta: AGENTS.doubaowork,
  capabilities: getAgentCapability("doubaowork"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: [],
      binPaths: [],
      apps: platform === "win32" ? ["DoubaoWork/DoubaoWork.exe"] : ["DoubaoWork.app"],
      dataPaths: [
        doubaoWorkIndexedDbDir(homeDir, platform, env),
        doubaoWorkDataDir(homeDir, platform, env),
      ],
    }),
  },
  discovery: {
    dataDirs: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => [
      doubaoWorkIndexedDbDir(homeDir, platform, env),
    ],
    discover: (opts = {}) => toDoubaoResult(discoverDoubaoWorkConversations(opts)),
    discoverAsync: async (opts = {}) => toDoubaoResult(await discoverDoubaoWorkConversationsAsync(opts)),
  },
  parser: {
    parseSession: (rawInput) => {
      if (!Buffer.isBuffer(rawInput)) return { entries: [], usages: [] };
      const list = parseDoubaoWorkBuffer(rawInput);
      return { entries: Array.isArray(list) ? list : [], usages: [] };
    },
  },
  conversation: {
    takesFilePath: true,
    fromSource: (source) => buildDoubaoWorkConversation(source),
  },
});
