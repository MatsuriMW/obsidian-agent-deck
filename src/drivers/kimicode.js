// Kimi Code vertical driver (JSONL + ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  buildKimiCodeConversation,
  discoverKimiCodeSessions,
  discoverKimiCodeSessionsAsync,
  kimiCodeDataDirs,
  parseKimiCodeSession,
} from "../adapters/kimicode-sessions.js";
import { createAcpDriver, createJsonlDriver } from "./driver-contract.js";

const caps = getAgentCapability("kimicode");

export const kimicodeDriver = createAcpDriver(
  createJsonlDriver({
    id: "kimicode",
    meta: AGENTS.kimicode,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
        binNames: ["kimi", "kimi-code"],
        binPaths: [
          path.join(homeDir, ".local", "bin", "kimi"),
          path.join(homeDir, ".local", "bin", "kimi-code"),
        ],
        apps: platform === "win32" ? ["Kimi Code/Kimi Code.exe"] : ["Kimi Code.app"],
        dataPaths: kimiCodeDataDirs(homeDir, env),
      }),
    },
    discovery: {
      dataDirs: ({ homeDir = os.homedir(), env = process.env } = {}) => kimiCodeDataDirs(homeDir, env),
      discover: (opts = {}) => discoverKimiCodeSessions(opts),
      discoverAsync: (opts = {}) => discoverKimiCodeSessionsAsync(opts),
    },
    parser: {
      parseSession: (rawText, meta, fallback) => parseKimiCodeSession(rawText, meta, fallback),
    },
    sessionBatch: {
      scan: async ({
        usage, settings, homeDir, scope, activeIds, readTextFile, isCacheHit, ingestSession,
        remoteKimiCodeDirGroups, resolveRemoteHostForPath,
      }) => {
        const { sessions: localSessions } = await discoverKimiCodeSessionsAsync({ homeDir });
        const remoteGroups = await Promise.all(
          remoteKimiCodeDirGroups(settings).map((baseDirs) => discoverKimiCodeSessionsAsync({ baseDirs })),
        );
        const sessions = [...localSessions, ...remoteGroups.flatMap((g) => g.sessions || [])];
        for (const sess of sessions) {
          const sid = sess.id;
          activeIds.add(sid);
          const isArchived = Boolean(sess.meta?.archived || sess.meta?.archivedAt);
          if (isArchived) usage.archived.add(sid);
          else usage.archived.delete(sid);
          const prevMeta = usage.meta.get(sid);
          if (prevMeta) prevMeta.archived = isArchived;
          const key = `${sess.wirePath || sess.metaPath}#${sid}`;
          const remoteHost = resolveRemoteHostForPath(sess.wirePath || sess.metaPath, settings);
          const previous = usage.files.get(key);
          if (isCacheHit(previous, sess.size, sess.mtimeMs, scope)) continue;
          let wireText = "";
          if (sess.wirePath) {
            try { wireText = await readTextFile(sess.wirePath); } catch { /* empty */ }
          }
          const parsed = parseKimiCodeSession(wireText, sess.meta || {}, sess);
          if (!parsed.lastAt) continue;
          ingestSession({
            key, sid, previous,
            size: sess.size, mtime: sess.mtimeMs,
            cwd: parsed.cwd || "", app: sess.app || "desktop", model: parsed.model || "",
            fcTitle: parsed.hasClientTitle ? parsed.title : "", title: parsed.title, clientTitle: parsed.hasClientTitle,
            remoteHost, defaultAt: parsed.lastAt, entries: parsed.entries, usages: parsed.usages,
            fallbackModel: parsed.model || "", isAssistantFinished: (e) => !e.streaming,
            startedAt: parsed.startedAt, archived: parsed.archived,
            onLive: (live) => {
              live.state = parsed.state;
              live.step = parsed.lastStep || "";
              if (parsed.archived) usage.archived.add(sid);
              else usage.archived.delete(sid);
            },
          });
        }
      },
    },
    conversation: {
      takesFilePath: true,
      fromSource: (source) => buildKimiCodeConversation(source),
    },
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "kimicode-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
