// Grok Build (formerly Cursor) vertical driver (Hook + SQLite metadata + ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  CURSOR_HOOK_VERSION,
  CURSOR_MIN_VERSION,
  buildCursorConversation,
  cursorEventsDir,
  cursorHooksStatus,
  cursorStateDbPaths,
  cursorTrackingDbPath,
  discoverCursorProjects,
  ingestCursorEvent,
  installCursorHooks,
  isCursorRunning,
  readCursorDbMeta,
  readCursorTranscript,
  uninstallCursorHooks,
} from "../adapters/cursor-sessions.js";
import { createAcpDriver, createHookDriver } from "./driver-contract.js";

const caps = getAgentCapability("cursor");

export const cursorDriver = createAcpDriver(
  createHookDriver({
    id: "cursor",
    meta: AGENTS.cursor,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
        binNames: ["cursor", "grok-build", "grokbuild", "agent", "cursor-agent"],
        binPaths: [],
        apps: platform === "win32"
          ? [
              "Grok Build/Grok Build.exe",
              "Grok Build/GrokBuild.exe",
              "GrokBuild/Grok Build.exe",
              "GrokBuild/GrokBuild.exe",
              "grok-build/Grok Build.exe",
              "grok-build/grok-build.exe",
              "grokbuild/Grok Build.exe",
              "Grok Build/Cursor.exe",
              "cursor/Cursor.exe",
              "Cursor/Cursor.exe",
            ]
          : ["Grok Build.app", "Cursor.app"],
        // Exclude plugin-managed cursor-events, hooks.json, and bare ~/.grok (which holds unrelated skills).
        dataPaths: [
          path.join(homeDir, ".cursor"),
          path.join(homeDir, ".grokbuild"),
          path.join(homeDir, ".grok-build"),
          cursorTrackingDbPath(homeDir),
          ...cursorStateDbPaths(homeDir, platform, env),
        ],
      }),
    },
    hooks: {
      minVersion: CURSOR_MIN_VERSION,
      hookVersion: CURSOR_HOOK_VERSION,
      eventsDir: (homeDir = "") => cursorEventsDir(homeDir),
      status: (opts = {}) => cursorHooksStatus(opts),
      install: (opts = {}) => installCursorHooks(opts),
      uninstall: (opts = {}) => uninstallCursorHooks(opts),
      isRunning: (opts = {}) => isCursorRunning(opts),
      ingestEvent: (ctx, d, fc, touched) => ingestCursorEvent(ctx, d, fc, touched),
      readDbMeta: (sids, opts = {}) => readCursorDbMeta(sids, opts),
    },
    conversation: {
      fromSource: (source, transcriptText = "") => buildCursorConversation(source, transcriptText),
      readTranscript: (eventsText, fallbackPath = "") => readCursorTranscript(eventsText, fallbackPath),
    },
    projects: {
      discover: discoverCursorProjects,
    },
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "cursor-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
