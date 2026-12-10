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
  sessionBatch: {
    resolveTracked: (settings, enabled) => new Set(
      enabled && Array.isArray(settings.grokBotTrackedBotIds)
        ? settings.grokBotTrackedBotIds.map((x) => String(x || "").trim()).filter(Boolean)
        : [],
    ),
    scan: async ({ usage, settings, homeDir, scope, tracked, activeIds, statFile, readTextFile, isCacheHit, ingestSession }) => {
      const storage = discoverGrokBotStorage(
        settings.grokBotPersistenceDir ? { persistenceDir: settings.grokBotPersistenceDir } : { homeDir },
      );
      for (const bot of storage.bots) {
        if (!tracked.has(bot.id) || !bot.transcriptPath) continue;
        let st;
        try { st = await statFile(bot.transcriptPath); } catch { continue; }
        activeIds.add(bot.id);
        const key = `${bot.transcriptPath}#${bot.id}`;
        const previous = usage.files.get(key);
        const awaiting = Boolean(bot.awaitingUserResponse);
        if (isCacheHit(previous, st.size, st.mtimeMs, scope) && previous.metaRead === awaiting && previous.titles?.get(bot.id) === bot.name) continue;
        let rawText;
        try { rawText = await readTextFile(bot.transcriptPath); } catch { continue; }
        const parsed = parseGrokBotTranscript(rawText, bot);
        if (!parsed) continue;
        ingestSession({
          key, sid: bot.id, previous,
          size: st.size, mtime: st.mtimeMs, metaRead: awaiting,
          fcTitle: bot.name, title: bot.name, clientTitle: Boolean(bot.name),
          entries: parsed.entries,
          fallbackText: bot.description || bot.lastPreview || "",
          onLive: (live) => { live.state = parsed.state; live.step = parsed.step; },
        });
      }
    },
  },
  conversation: {
    fromSource: (source) => buildGrokBotConversation(source),
  },
});
