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
  sessionBatch: {
    resolveTracked: (settings, enabled) => {
      const maxTracked = Math.max(1, Math.min(20, Number(settings.museMaxTracked) || 5));
      const configuredIds = Array.isArray(settings.museTrackedIds) ? settings.museTrackedIds : ["hatch-main"];
      return new Set(
        enabled ? [...new Set(configuredIds.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, maxTracked) : [],
      );
    },
    resolveScope: (token, settings) => {
      const baseScope = token === -1 ? 0 : token;
      return settings.museTrackProactive === true ? -(baseScope + 1) : (baseScope + 1);
    },
    scan: async ({ usage, settings, homeDir, scope, tracked, activeIds, statFile, readTextFile, isCacheHit, ingestSession }) => {
      const storage = discoverMuseConversations(settings.museCacheDir ? { cacheDir: settings.museCacheDir } : { homeDir });
      const trackProactive = settings.museTrackProactive === true;
      for (const conv of storage.conversations) {
        if (!tracked.has(conv.id)) continue;
        let st;
        try { st = await statFile(conv.filePath); } catch { continue; }
        const sid = conv.id;
        activeIds.add(sid);
        const key = `${conv.filePath}#${sid}`;
        const previous = usage.files.get(key);
        if (isCacheHit(previous, st.size, st.mtimeMs, scope)) continue;
        let rawText;
        try { rawText = await readTextFile(conv.filePath); } catch { continue; }
        const parsed = parseMuseConversation(rawText, conv);
        if (!parsed) continue;
        const visibleEntries = trackProactive ? parsed.entries : parsed.entries.filter((e) => !e.isProactive);
        const lastParsed = parsed.entries[parsed.entries.length - 1];
        ingestSession({
          key, sid, previous,
          size: st.size, mtime: st.mtimeMs,
          fcTitle: parsed.title, title: parsed.title, clientTitle: Boolean(parsed.title),
          entries: visibleEntries,
          onLive: (live) => {
            if (trackProactive || !lastParsed?.isProactive) {
              live.state = parsed.state;
              live.step = parsed.step;
            }
          },
        });
      }
    },
  },
  conversation: {
    fromSource: (source) => buildMuseConversation(source),
  },
});
