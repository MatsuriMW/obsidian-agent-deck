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
  parseChatCutChatAsync,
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
  sessionBatch: {
    scan: async ({ usage, homeDir, scope, activeIds, isCacheHit, ingestSession }) => {
      const { sessions } = await discoverChatCutSessionsAsync({ homeDir });
      for (const sess of sessions) {
        const key = `${sess.chatDir}#${sess.id}`;
        const previous = usage.files.get(key);
        if (usage.stale("chatcut", sess.mtimeMs) && !previous) continue;
        if (isCacheHit(previous, sess.size, sess.mtimeMs, scope)) {
          activeIds.add(sess.id);
          continue;
        }
        const parsed = await parseChatCutChatAsync(sess);
        if (!parsed || !parsed.lastAt) continue;
        const sid = parsed.id;
        activeIds.add(sid);
        ingestSession({
          key, sid, previous,
          size: sess.size, mtime: sess.mtimeMs,
          app: "desktop", model: parsed.model || "",
          fcTitle: parsed.hasClientTitle ? parsed.title : "", title: parsed.title, clientTitle: parsed.hasClientTitle,
          defaultAt: parsed.lastAt, entries: parsed.entries, usages: parsed.usages,
          fallbackModel: parsed.model || "", isAssistantFinished: (e) => !e.streaming,
          startedAt: parsed.startedAt,
          onLive: (live) => { live.state = parsed.state; live.err = parsed.err || ""; live.step = parsed.lastStep || ""; },
        });
      }
    },
  },
  conversation: {
    takesFilePath: true,
    fromSource: (source) => buildChatCutConversation(source),
  },
});
