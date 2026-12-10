// Doubao Work (豆包工作) vertical driver (IndexedDB LevelDB metadata only; never decrypts messages.db).

import path from "path";
import os from "os";
import { AGENTS, dayKey } from "../constants.js";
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
  sessionBatch: {
    scan: async ({
      usage, homeDir, floor, strictSince, touched, scope, activeIds,
      isCacheHit, createFc, commitSession, buildMeta,
    }) => {
      const storage = await discoverDoubaoWorkConversationsAsync({ homeDir });
      for (const conv of storage.conversations) {
        const sid = conv.id;
        const at = conv.lastAt || conv.startedAt;
        if (!at) continue;
        if (strictSince && at < floor) continue;
        const convDir = conv.filePath ? path.dirname(conv.filePath) : storage.indexedDbDir;
        const key = `${convDir}#${sid}`;
        const previous = usage.files.get(key);
        if (usage.stale("doubaowork", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
        activeIds.add(sid);
        if (isCacheHit(previous, storage.size, storage.mtimeMs, scope)) continue;

        const fc = createFc({
          key, sid, size: storage.size, mtime: storage.mtimeMs,
          title: conv.hasClientTitle ? conv.title : "", previous,
        });
        const { s } = usage.touchSess(fc, touched, conv.startedAt || at, sid, "", "desktop");
        if (at !== conv.startedAt) usage.touchSess(fc, touched, at, sid, "", "desktop");
        s.text = conv.title;
        const v = usage.liveOf(fc, sid, at);
        v.cwd = "";
        v.app = "desktop";
        v.title = conv.title;
        v.state = "wait";
        v.step = "";
        commitSession(fc, {
          previous, key, sid, clientTitle: conv.hasClientTitle, title: conv.title,
          meta: buildMeta(fc, {
            title: conv.title, clientTitle: conv.hasClientTitle, text: conv.title, startedAt: conv.startedAt || at,
          }),
        });
      }
    },
  },
  conversation: {
    takesFilePath: true,
    fromSource: (source) => buildDoubaoWorkConversation(source),
  },
});
