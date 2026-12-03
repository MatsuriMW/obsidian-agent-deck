// Antigravity CLI & IDE vertical driver (stream-json / brain JSONL).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { ingestAntigravityLine } from "../agent-ingestors.js";
import { createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
} from "./jsonl-helpers.js";

function antigravitySessionDirs({ homeDir = os.homedir() } = {}) {
  return [
    path.join(homeDir, ".gemini", "antigravity", "brain"),
    path.join(homeDir, ".gemini", "antigravity-cli", "brain"),
  ];
}

export const antigravityDriver = createJsonlDriver({
  id: "antigravity",
  meta: AGENTS.antigravity,
  capabilities: getAgentCapability("antigravity"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, appDirs = [] } = {}) => ({
      binNames: ["agy"],
      binPaths: [
        ...appDirs.map((d) => path.join(d, "Antigravity.app", "Contents", "Resources", "app", "bin", "agy")),
        path.join(homeDir, ".local", "bin", "agy"),
        path.join(homeDir, ".npm-global", "bin", "agy"),
      ],
      apps: platform === "win32" ? ["Antigravity/Antigravity.exe"] : ["Antigravity.app"],
      dataPaths: [
        path.join(homeDir, ".gemini", "antigravity"),
        path.join(homeDir, ".gemini", "antigravity-cli"),
      ],
    }),
  },
  discovery: {
    dataDirs: (opts = {}) => antigravitySessionDirs(opts),
    discover: (opts = {}) => discoverJsonlFiles(antigravitySessionDirs(opts), { depth: 4 }),
    discoverAsync: (opts = {}) => discoverJsonlFilesAsync(antigravitySessionDirs(opts), { depth: 4 }),
  },
  parser: {
    parseSession: makeJsonlParser("antigravity", ingestAntigravityLine),
  },
});
