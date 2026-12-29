// Antigravity CLI & IDE vertical driver (stream-json / brain JSONL).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { ingestAntigravityLine } from "../tracking/agent-ingestors.js";
import { discoverAntigravityProjects } from "../adapters/antigravity-workspace.js";
import { cleanUserPrompt, isPromptText } from "../core/prompt-text.js";
import { splitLines, stripBom } from "../infra/platform.js";
import { createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
} from "./jsonl-helpers.js";

function parseAntigravityConversation(source) {
  const messages = [];
  for (const line of splitLines(stripBom(source))) {
    if (!line || (!line.includes("USER_INPUT") && !line.includes("PLANNER_RESPONSE"))) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const at = Date.parse(d.created_at) || 0;
    if (d.type === "USER_INPUT") {
      const text = cleanUserPrompt(String(d.content || ""));
      if (text && isPromptText(text)) messages.push({ role: "user", text, at });
    } else if (d.type === "PLANNER_RESPONSE" && typeof d.content === "string" && d.content.trim()) {
      messages.push({ role: "assistant", text: d.content.trim(), at });
    }
  }
  return messages;
}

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
  stream: {
    roots: antigravitySessionDirs,
    walkDepth: 4,
    skipDirs: ["steps", "chunks", "browser_sandbox", "scratch"],
    onlyFiles: ["transcript.jsonl"],
  },
  parser: {
    parseSession: makeJsonlParser("antigravity", ingestAntigravityLine),
  },
  conversation: {
    fromSource: (source) => parseAntigravityConversation(source),
  },
  projects: {
    discover: discoverAntigravityProjects,
  },
});
