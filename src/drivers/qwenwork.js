// QwenWork (千问办公) vertical driver (JSONL + optional OpenCode-style .harness SQLite).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome } from "../platform.js";
import { stripQwenWorkContext } from "../prompt-text.js";
import { ingestClaudeLine } from "../agent-ingestors.js";
import { openCodeSqliteMessages, openCodeSqliteSessions } from "../adapters/sqlite-session-helpers.js";
import { createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
  parseStandardJsonlConversation,
} from "./jsonl-helpers.js";

function qwenHomeDir(homeDir = os.homedir(), env = process.env) {
  return env.QWENWORK_HOME ? expandHome(env.QWENWORK_HOME, homeDir) : path.join(homeDir, ".qwenworkcn");
}

function qwenProjectDirs({ homeDir = os.homedir(), env = process.env } = {}) {
  return [path.join(qwenHomeDir(homeDir, env), "projects")];
}

export const qwenworkDriver = createJsonlDriver({
  id: "qwenwork",
  meta: AGENTS.qwenwork,
  capabilities: getAgentCapability("qwenwork"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: [],
      binPaths: [],
      apps: platform === "win32"
        ? ["QwenWorkCN/QwenWorkCN.exe", "QwenWork/QwenWork.exe"]
        : ["QwenWorkCN.app", "QwenWork.app", "千问办公.app"],
      dataPaths: [qwenHomeDir(homeDir, env)],
    }),
  },
  discovery: {
    dataDirs: (opts = {}) => qwenProjectDirs(opts),
    discover: (opts = {}) => discoverJsonlFiles(qwenProjectDirs(opts), { depth: 5 }),
    discoverAsync: (opts = {}) => discoverJsonlFilesAsync(qwenProjectDirs(opts), { depth: 5 }),
  },
  parser: {
    parseSession: makeJsonlParser("qwenwork", ingestClaudeLine),
  },
  sqlite: {
    sessions: openCodeSqliteSessions,
    messages: (db, sid) => openCodeSqliteMessages(db, sid, { stripUserText: stripQwenWorkContext }),
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("qwenwork", source),
  },
});
