// MiniMax Code vertical driver (SQLite + ACP).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome } from "../platform.js";
import { minimaxMessages, minimaxSessions } from "../adapters/minimax-sessions.js";
import { createAcpDriver, createSqliteDriver } from "./driver-contract.js";

const caps = getAgentCapability("minimax");

function resolveMinimaxHome(homeDir = os.homedir(), env = process.env) {
  if (env.MINIMAX_DATA_DIR) return expandHome(env.MINIMAX_DATA_DIR, homeDir);
  if (env.MAVIS_DATA_DIR) return expandHome(env.MAVIS_DATA_DIR, homeDir);
  return path.join(homeDir, ".minimax");
}

function minimaxDbPaths({ homeDir = os.homedir(), env = process.env } = {}) {
  return [path.join(resolveMinimaxHome(homeDir, env), "v2", "sqlite", "runtime-state.sqlite")];
}

export const minimaxDriver = createAcpDriver(
  createSqliteDriver({
    id: "minimax",
    meta: AGENTS.minimax,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
        binNames: ["mcode"],
        binPaths: [
          path.join(homeDir, ".minimax-code", "bin", "mcode"),
          path.join(homeDir, ".local", "bin", "mcode"),
          path.join(homeDir, ".npm-global", "bin", "mcode"),
          path.join(homeDir, ".bun", "bin", "mcode"),
        ],
        apps: platform === "win32"
          ? ["MiniMax Code/MiniMax Code.exe", "MiniMax/MiniMax Code.exe"]
          : ["MiniMax Code.app"],
        dataPaths: [resolveMinimaxHome(homeDir, env), path.join(homeDir, ".mavis")],
      }),
    },
    sqlite: {
      dbPaths: minimaxDbPaths,
      sessions: minimaxSessions,
      messages: minimaxMessages,
    },
  }),
  {
    args: caps.acpArgs || ["acp"],
    defaultModel: caps.acpDefaultModel || "minimax-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
