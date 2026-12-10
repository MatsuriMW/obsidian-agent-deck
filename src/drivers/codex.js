// Codex CLI & Desktop vertical driver (JSONL + state SQLite).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome } from "../platform.js";
import { ingestCodexLine } from "../agent-ingestors.js";
import { createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
  parseStandardJsonlConversation,
} from "./jsonl-helpers.js";

function codexHomeDir(homeDir = os.homedir(), env = process.env) {
  return env.CODEX_HOME ? expandHome(env.CODEX_HOME, homeDir) : path.join(homeDir, ".codex");
}

function codexSessionDirs({ homeDir = os.homedir(), env = process.env } = {}) {
  const root = codexHomeDir(homeDir, env);
  return [path.join(root, "sessions"), path.join(root, "archived_sessions")];
}

export const codexDriver = createJsonlDriver({
  id: "codex",
  meta: AGENTS.codex,
  capabilities: getAgentCapability("codex"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env, appDirs = [] } = {}) => ({
      binNames: ["codex"],
      binPaths: [
        ...appDirs.map((d) => path.join(d, "Codex.app", "Contents", "Resources", "codex")),
        path.join(homeDir, ".local", "bin", "codex"),
        path.join(homeDir, ".npm-global", "bin", "codex"),
        path.join(homeDir, ".bun", "bin", "codex"),
      ],
      apps: platform === "win32" ? ["Codex/Codex.exe", "OpenAI/Codex/Codex.exe"] : ["Codex.app"],
      dataPaths: [codexHomeDir(homeDir, env)],
    }),
  },
  discovery: {
    dataDirs: (opts = {}) => codexSessionDirs(opts),
    discover: (opts = {}) => discoverJsonlFiles(codexSessionDirs(opts), { depth: 5 }),
    discoverAsync: (opts = {}) => discoverJsonlFilesAsync(codexSessionDirs(opts), { depth: 5 }),
  },
  stream: {
    roots: codexSessionDirs,
    walkDepth: 5,
    ignoreFiles: ["session_index.jsonl"],
  },
  parser: {
    parseSession: makeJsonlParser("codex", ingestCodexLine),
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("codex", source),
  },
});
