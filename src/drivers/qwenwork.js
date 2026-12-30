// QwenWork (千问办公) vertical driver (JSONL + optional OpenCode-style .harness SQLite).

import fs from "fs";
import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome } from "../infra/platform.js";
import { stripQwenWorkContext } from "../core/prompt-text.js";
import { ingestClaudeLine } from "../tracking/agent-ingestors.js";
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

function qwenWorkDbPaths({ homeDir = os.homedir(), env = process.env } = {}) {
  const out = [];
  const harnessDir = path.join(qwenHomeDir(homeDir, env), ".harness");
  try {
    for (const e of fs.readdirSync(harnessDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const db = path.join(harnessDir, e.name, "qwenwork", "qwenwork.db");
      if (fs.existsSync(db)) out.push(db);
    }
  } catch { /* older version has no .harness directory */ }
  return out;
}

async function qwenWorkDbPathsAsync({ homeDir = os.homedir(), env = process.env } = {}) {
  const out = [];
  const harnessDir = path.join(qwenHomeDir(homeDir, env), ".harness");
  try {
    for (const e of await fs.promises.readdir(harnessDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const db = path.join(harnessDir, e.name, "qwenwork", "qwenwork.db");
      if (await fs.promises.access(db).then(() => true, () => false)) out.push(db);
    }
  } catch { /* older version has no .harness directory */ }
  return out;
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
  stream: {
    roots: qwenProjectDirs,
    walkDepth: 5,
  },
  parser: {
    parseSession: makeJsonlParser("qwenwork", ingestClaudeLine),
  },
  sqlite: {
    dbPaths: qwenWorkDbPaths,
    dbPathsAsync: qwenWorkDbPathsAsync,
    sessions: openCodeSqliteSessions,
    messages: (db, sid) => openCodeSqliteMessages(db, sid, { stripUserText: stripQwenWorkContext }),
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("qwenwork", source),
  },
});
