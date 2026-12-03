// Cindy vertical driver (SQLite Electron desktop).

import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  cindyDataDirs,
  cindyDatabases,
  cindyDelegatedSids,
  cindyMessages,
  cindySessions,
} from "../adapters/cindy-sessions.js";
import { createSqliteDriver } from "./driver-contract.js";

export const cindyDriver = createSqliteDriver({
  id: "cindy",
  meta: AGENTS.cindy,
  capabilities: getAgentCapability("cindy"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: [],
      binPaths: [],
      apps: platform === "win32" ? ["Cindy/Cindy.exe", "CindyGlobal/Cindy.exe"] : ["Cindy.app", "Cindy Global.app"],
      dataPaths: [
        ...cindyDatabases({ homeDir, platform, env }),
        ...cindyDataDirs({ homeDir, platform, env }),
      ],
    }),
  },
  sqlite: {
    dbPaths: (opts = {}) => cindyDatabases(opts),
    sessions: cindySessions,
    messages: cindyMessages,
    delegatedSids: cindyDelegatedSids,
  },
});
