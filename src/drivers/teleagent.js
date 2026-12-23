// TeleAgent vertical driver (SQLite OpenCode-derived desktop).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { osLocalAppDataDir } from "../infra/platform.js";
import { stripTeleAgentContext } from "../core/prompt-text.js";
import { teleAgentDatabases } from "../adapters/teleagent.js";
import { openCodeSqliteMessages, openCodeSqliteSessions } from "../adapters/sqlite-session-helpers.js";
import { createSqliteDriver } from "./driver-contract.js";

export const teleagentDriver = createSqliteDriver({
  id: "teleagent",
  meta: AGENTS.teleagent,
  capabilities: getAgentCapability("teleagent"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env, appDirs = [] } = {}) => ({
      binNames: ["teleagent"],
      binPaths: [
        ...appDirs.map((d) => path.join(d, "TeleClaw", "TeleAgent", "TeleAgent.exe")),
        path.join(homeDir, ".local", "share", "TeleAgent", "runtimes", "super-agent-code", "bin", "TeleAgent.exe"),
      ],
      apps: platform === "win32" ? ["TeleClaw/TeleAgent/TeleAgent.exe", "TeleAgent/TeleAgent.exe"] : [],
      dataPaths: [
        path.join(homeDir, ".local", "share", "TeleAgent"),
        ...(platform === "win32" ? [path.join(osLocalAppDataDir({ homeDir, platform, env }), "TeleAgent")] : []),
      ],
    }),
  },
  sqlite: {
    dbPaths: (opts = {}) => teleAgentDatabases(opts),
    sessions: openCodeSqliteSessions,
    messages: (db, sid) => openCodeSqliteMessages(db, sid, { stripUserText: stripTeleAgentContext }),
  },
});
