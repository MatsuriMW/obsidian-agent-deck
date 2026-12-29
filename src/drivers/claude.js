// Claude Code vertical driver (JSONL + Desktop sessions).

import fs from "fs";
import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome, osLocalAppDataDir, osUserDataDir } from "../infra/platform.js";
import { ingestClaudeLine } from "../tracking/agent-ingestors.js";
import { createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
  parseStandardJsonlConversation,
} from "./jsonl-helpers.js";

function claudeEnvProjectDirs(homeDir = os.homedir(), env = process.env) {
  return String(env.CLAUDE_CONFIG_DIR || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((d) => expandHome(d, homeDir));
}

function claudeSessionDirs({ homeDir = os.homedir(), env = process.env } = {}) {
  return [
    path.join(homeDir, ".claude", "projects"),
    path.join(homeDir, ".config", "claude", "projects"),
    ...claudeEnvProjectDirs(homeDir, env).map((d) => path.join(d, "projects")),
  ];
}

function winClaudeMsixSessionDirs({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  if (platform !== "win32") return [];
  const pkgsDir = path.join(osLocalAppDataDir({ homeDir, platform, env }), "Packages");
  try {
    return fs.readdirSync(pkgsDir, { withFileTypes: true })
      .filter((ent) => (ent.isDirectory() || ent.isSymbolicLink()) && /^Claude_/i.test(ent.name))
      .map((ent) => path.join(pkgsDir, ent.name, "LocalCache", "Roaming", "Claude", "claude-code-sessions"));
  } catch {
    return [];
  }
}

export const claudeDriver = createJsonlDriver({
  id: "claude",
  meta: AGENTS.claude,
  capabilities: getAgentCapability("claude"),
  detection: {
    // Deliberately exclude bare Claude.app so chat-only Claude Desktop users don't get Claude Code auto-enabled.
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: ["claude"],
      binPaths: [
        path.join(homeDir, ".local", "bin", "claude"),
        path.join(homeDir, ".npm-global", "bin", "claude"),
        path.join(homeDir, ".bun", "bin", "claude"),
      ],
      apps: [],
      dataPaths: [
        path.join(homeDir, ".claude", "projects"),
        path.join(homeDir, ".claude", ".credentials.json"),
        path.join(homeDir, ".claude", "settings.json"),
        path.join(homeDir, ".config", "claude", "projects"),
        ...claudeEnvProjectDirs(homeDir, env).flatMap((d) => [path.join(d, "projects"), d]),
        path.join(osUserDataDir({ homeDir, platform, env }), "Claude", "claude-code-sessions"),
        ...winClaudeMsixSessionDirs({ homeDir, platform, env }),
      ],
    }),
  },
  discovery: {
    dataDirs: (opts = {}) => claudeSessionDirs(opts),
    discover: (opts = {}) => discoverJsonlFiles(claudeSessionDirs(opts), { depth: 5 }),
    discoverAsync: (opts = {}) => discoverJsonlFilesAsync(claudeSessionDirs(opts), { depth: 5 }),
  },
  stream: {
    roots: claudeSessionDirs,
    walkDepth: 5,
  },
  parser: {
    parseSession: makeJsonlParser("claude", ingestClaudeLine),
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("claude", source),
  },
});
