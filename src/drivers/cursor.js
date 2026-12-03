// Cursor vertical driver (Hook + SQLite metadata + ACP).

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
  cursorStateDbPath,
  cursorTrackingDbPath,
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
        binNames: ["cursor", "agent", "cursor-agent"],
        binPaths: [],
        apps: platform === "win32" ? ["cursor/Cursor.exe", "Cursor/Cursor.exe"] : ["Cursor.app"],
        // Exclude plugin-managed cursor-events and hooks.json so uninstalled Cursor is not misdetected.
        dataPaths: [
          path.join(homeDir, ".cursor"),
          cursorTrackingDbPath(homeDir),
          cursorStateDbPath(homeDir, platform, env),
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
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "cursor-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
