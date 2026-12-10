// T3 Code vertical driver (SQLite orchestration v1/v2).

import fs from "fs";
import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome } from "../platform.js";
import {
  t3CodeDelegatedSids,
  t3CodeMessages,
  t3CodeSessions,
} from "../adapters/t3code-sessions.js";
import { createSqliteDriver } from "./driver-contract.js";

function resolveT3DataDir(homeDir = os.homedir(), env = process.env) {
  if (env.T3_DATA_DIR) return expandHome(env.T3_DATA_DIR, homeDir);
  if (env.T3_STATE_DIR) return expandHome(env.T3_STATE_DIR, homeDir);
  return path.join(homeDir, ".t3", "userdata");
}

function t3CodeDbPaths({ homeDir = os.homedir(), env = process.env } = {}) {
  const dir = resolveT3DataDir(homeDir, env);
  const v2 = path.join(dir, "statev2.sqlite");
  return [fs.existsSync(v2) ? v2 : path.join(dir, "state.sqlite")];
}

async function t3CodeDbPathsAsync({ homeDir = os.homedir(), env = process.env } = {}) {
  const dir = resolveT3DataDir(homeDir, env);
  const v2 = path.join(dir, "statev2.sqlite");
  const hasV2 = await fs.promises.access(v2).then(() => true, () => false);
  return [hasV2 ? v2 : path.join(dir, "state.sqlite")];
}

export const t3codeDriver = createSqliteDriver({
  id: "t3code",
  meta: AGENTS.t3code,
  capabilities: getAgentCapability("t3code"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => {
      const t3DataDir = resolveT3DataDir(homeDir, env);
      return {
        binNames: ["t3"],
        binPaths: [
          path.join(homeDir, ".t3", "bin", "t3"),
          path.join(homeDir, ".local", "bin", "t3"),
        ],
        apps: platform === "win32"
          ? ["T3 Code/T3 Code.exe", "T3 Code (Beta)/T3 Code (Beta).exe"]
          : ["T3 Code (Beta).app", "T3 Code.app"],
        dataPaths: [
          path.join(t3DataDir, "statev2.sqlite"),
          path.join(t3DataDir, "state.sqlite"),
          t3DataDir,
          path.join(homeDir, ".t3"),
        ],
      };
    },
  },
  sqlite: {
    dbPaths: t3CodeDbPaths,
    dbPathsAsync: t3CodeDbPathsAsync,
    sessions: t3CodeSessions,
    messages: t3CodeMessages,
    delegatedSids: t3CodeDelegatedSids,
  },
});
