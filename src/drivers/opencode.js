// OpenCode vertical driver (SQLite + ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { openCodeSqliteMessages, openCodeSqliteSessions } from "../adapters/sqlite-session-helpers.js";
import { createAcpDriver, createSqliteDriver } from "./driver-contract.js";

const caps = getAgentCapability("opencode");

function openCodeDbPaths({ homeDir = os.homedir() } = {}) {
  return [path.join(homeDir, ".local", "share", "opencode", "opencode.db")];
}

export const opencodeDriver = createAcpDriver(
  createSqliteDriver({
    id: "opencode",
    meta: AGENTS.opencode,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, appDirs = [] } = {}) => ({
        binNames: ["opencode", "opencode-cli"],
        binPaths: [
          ...appDirs.map((d) => path.join(d, "OpenCode.app", "Contents", "Resources", "opencode-cli")),
          path.join(homeDir, ".opencode", "bin", "opencode"),
          path.join(homeDir, ".local", "bin", "opencode"),
          path.join(homeDir, ".npm-global", "bin", "opencode"),
          path.join(homeDir, ".bun", "bin", "opencode"),
        ],
        apps: platform === "win32" ? ["OpenCode/OpenCode.exe"] : ["OpenCode.app"],
        dataPaths: [path.join(homeDir, ".local", "share", "opencode"), path.join(homeDir, ".opencode")],
      }),
    },
    sqlite: {
      dbPaths: openCodeDbPaths,
      sessions: openCodeSqliteSessions,
      messages: openCodeSqliteMessages,
    },
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "opencode-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
