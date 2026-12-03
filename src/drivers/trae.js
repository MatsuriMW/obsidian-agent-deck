// Trae Desktop (Trae CN / Global) vertical driver (Hooks + ACP; never decrypts SQLCipher database.db).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  TRAE_HOOK_VERSION,
  buildTraeConversation,
  ingestTraeEvent,
  installTraeHooks,
  isTraeRunning,
  traeDataDirs,
  traeEventsDir,
  traeHooksStatus,
  uninstallTraeHooks,
} from "../adapters/trae-sessions.js";
import { createAcpDriver, createHookDriver } from "./driver-contract.js";

const caps = getAgentCapability("trae");

export const traeDriver = createAcpDriver(
  createHookDriver({
    id: "trae",
    meta: AGENTS.trae,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
        binNames: ["traecli", "trae-cli"],
        binPaths: [
          path.join(homeDir, ".local", "bin", "traecli"),
          path.join(homeDir, ".trae", "bin", "traecli"),
          path.join(homeDir, ".trae-cn", "bin", "traecli"),
        ],
        apps: platform === "win32" ? ["Trae CN/Trae CN.exe", "Trae/Trae.exe"] : ["Trae CN.app", "Trae.app"],
        // Exclude plugin-managed ~/.agent-deck/trae-events so uninstalled Trae is not misdetected.
        dataPaths: [
          path.join(homeDir, ".trae-cn"),
          path.join(homeDir, ".trae"),
          ...traeDataDirs(homeDir, platform, env),
        ],
      }),
    },
    hooks: {
      hookVersion: TRAE_HOOK_VERSION,
      eventsDir: (homeDir = "") => traeEventsDir(homeDir),
      status: (opts = {}) => traeHooksStatus(opts),
      install: (opts = {}) => installTraeHooks(opts),
      uninstall: (opts = {}) => uninstallTraeHooks(opts),
      isRunning: (opts = {}) => isTraeRunning(opts),
      ingestEvent: (ctx, d, fc, touched) => ingestTraeEvent(ctx, d, fc, touched),
    },
    conversation: {
      fromSource: (source) => buildTraeConversation(source),
    },
  }),
  {
    args: caps.acpArgs || ["acp", "serve"],
    defaultModel: caps.acpDefaultModel || "trae-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
