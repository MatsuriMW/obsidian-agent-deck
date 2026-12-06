#!/usr/bin/env node
// Concatenates modular Swift files in src/menubar/*.swift into src/menubar.swift.
// Keeps a single header + deduplicated imports block at the top so swiftc compiles one source file cleanly.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function syncMenuBarSwift(root = ROOT) {
  const partsDir = path.join(root, "src", "menubar");
  const target = path.join(root, "src", "menubar.swift");
  if (!fs.existsSync(partsDir)) return false;

  const files = fs.readdirSync(partsDir).filter((f) => f.endsWith(".swift")).sort();
  if (!files.length) return false;

  const imports = new Set();
  const bodyBlocks = [];

  for (let i = 0; i < files.length; i++) {
    const raw = fs.readFileSync(path.join(partsDir, files[i]), "utf8").replace(/\r\n/g, "\n");
    if (i === 0) {
      for (const line of raw.split("\n")) {
        const m = /^import\s+([A-Za-z0-9_]+)/.exec(line.trim());
        if (m) imports.add(m[1]);
      }
      bodyBlocks.push(raw.trimEnd());
      continue;
    }
    const filtered = raw.split("\n").filter((line) => {
      const m = /^import\s+([A-Za-z0-9_]+)/.exec(line.trim());
      if (!m) return true;
      return !imports.has(m[1]);
    });
    const trimmed = filtered.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
    if (trimmed) bodyBlocks.push(trimmed);
  }

  const next = bodyBlocks.join("\n\n") + "\n";
  const prev = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (prev !== next) fs.writeFileSync(target, next, "utf8");
  return prev !== next;
}

const sameEntryFile = (a, b) => (process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b));

if (process.argv[1] && sameEntryFile(process.argv[1], fileURLToPath(import.meta.url))) {
  syncMenuBarSwift();
}
