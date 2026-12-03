// Orca vertical driver (SQLite Electron desktop).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import {
  orcaDataDirs,
  orcaDatabases,
  orcaDelegatedSids,
  orcaMessages,
  orcaSessions,
} from "../adapters/orca-sessions.js";
import { createSqliteDriver } from "./driver-contract.js";

export const orcaDriver = createSqliteDriver({
  id: "orca",
  meta: AGENTS.orca,
  capabilities: getAgentCapability("orca"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env, appDirs = [] } = {}) => ({
      binNames: ["orca"],
      binPaths: platform === "win32" ? [] : appDirs.map((d) => path.join(d, "Orca.app", "Contents", "Resources", "bin", "orca")),
      apps: platform === "win32" ? ["Orca/Orca.exe"] : ["Orca.app"],
      dataPaths: [
        ...orcaDatabases({ homeDir, platform, env }),
        ...orcaDataDirs({ homeDir, platform, env }),
      ],
    }),
  },
  sqlite: {
    dbPaths: (opts = {}) => orcaDatabases(opts),
    sessions: orcaSessions,
    messages: orcaMessages,
    delegatedSids: orcaDelegatedSids,
  },
});
