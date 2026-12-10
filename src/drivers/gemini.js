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
    sessionBatch: {
      scan: async ({
        usage, settings, homeDir, scope, activeIds, readTextFile, isCacheHit, ingestSession,
        remoteGeminiDirs, resolveRemoteHostForPath,
      }) => {
        const { sessions: localSessions } = await discoverGeminiCliSessionsAsync({ homeDir });
        const remoteGroups = await Promise.all(
          remoteGeminiDirs(settings).map((baseDir) => discoverGeminiCliSessionsAsync({ baseDir })),
        );
        const sessions = [...localSessions, ...remoteGroups.flatMap((g) => g.sessions || [])];
        for (const sess of sessions) {
          const quickStale = usage.stale("gemini", sess.mtimeMs);
          const prevByPath = [...usage.files.values()].find((f) => f.agent === "gemini" && f.path.startsWith(`${sess.filePath}#`));
          if (quickStale && !prevByPath) continue;
          if (isCacheHit(prevByPath, sess.size, sess.mtimeMs, scope)) {
            activeIds.add(prevByPath.sid);
            continue;
          }
          let rawText;
          try { rawText = await readTextFile(sess.filePath); } catch { continue; }
          const parsed = parseGeminiCliSession(rawText, sess);
          if (!parsed || !parsed.lastAt) continue;
          const sid = parsed.id;
          activeIds.add(sid);
          const key = `${sess.filePath}#${sid}`;
          const remoteHost = resolveRemoteHostForPath(sess.filePath, settings);
          ingestSession({
            key, sid, previous: usage.files.get(key),
            size: sess.size, mtime: sess.mtimeMs,
            cwd: parsed.cwd || "", app: "cli", model: parsed.model || "",
            fcTitle: parsed.hasClientTitle ? parsed.title : "", title: parsed.title, clientTitle: parsed.hasClientTitle,
            remoteHost, defaultAt: parsed.lastAt, entries: parsed.entries, usages: parsed.usages,
            fallbackModel: parsed.model || "", isAssistantFinished: () => true,
            startedAt: parsed.startedAt,
            onLive: (live) => { live.state = parsed.state; live.err = parsed.err || ""; live.step = parsed.lastStep || ""; },
          });
        }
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
