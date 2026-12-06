// Custom Tracking Agent registry helpers: normalize user-configured tracking-only
// agent entries (reused built-in log formats or generic JSONL stream) and sync registries.

import path from "node:path";
import os from "node:os";
import { AGENTS, AGENT_ORDER, BUILTIN_AGENT_IDS } from "./constants.js";
import { registerAgentCapability, unregisterAgentCapability } from "./agent-registry.js";
import { agentDeckHomeDir, expandHome } from "./platform.js";

export const CUSTOM_TRACKING_FORMATS = Object.freeze([
  "generic-jsonl",
  "claude-jsonl",
  "opencode-sqlite",
  "workbuddy-jsonl",
  "codex-jsonl",
]);

const FORMAT_SET = new Set(CUSTOM_TRACKING_FORMATS);
const BUILTIN_SET = new Set(BUILTIN_AGENT_IDS);
const REGISTERED_TRACKING_IDS = new Set();

const CUSTOM_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

export function isCustomTrackingFormatJsonl(format) {
  return format === "generic-jsonl" || format === "claude-jsonl" || format === "workbuddy-jsonl" || format === "codex-jsonl";
}

export function isCustomTrackingFormatSqlite(format) {
  return format === "opencode-sqlite";
}

export function normalizeCustomTrackingId(raw, { reservedIds = null } = {}) {
  const id = String(raw || "").trim().toLowerCase();
  if (!CUSTOM_ID_RE.test(id)) return "";
  if (BUILTIN_SET.has(id)) return "";
  if (AGENTS[id]?.customAcp) return "";
  if (reservedIds && reservedIds.has(id)) return "";
  return id;
}

export function defaultCustomTrackingDir(id, { homeDir = "" } = {}) {
  const cleanId = String(id || "").trim().toLowerCase();
  if (!cleanId) return "";
  return path.join(agentDeckHomeDir({ homeDir }), "custom-events", cleanId);
}

export function resolveCustomTrackingPath(entry, { homeDir = "" } = {}) {
  if (!entry || typeof entry !== "object") return "";
  const rawPath = String(entry.path || "").trim();
  if (rawPath) return expandHome(rawPath, homeDir || os.homedir());
  if (entry.format === "generic-jsonl" && entry.id) {
    return defaultCustomTrackingDir(entry.id, { homeDir });
  }
  return "";
}

export function normalizeCustomTrackingEntry(raw, opts = {}) {
  if (!raw || typeof raw !== "object") return null;
  const id = normalizeCustomTrackingId(raw.id, opts);
  if (!id) return null;
  const rawFormat = String(raw.format ?? "generic-jsonl").trim().toLowerCase();
  const format = rawFormat || "generic-jsonl";
  if (!FORMAT_SET.has(format)) return null;
  const rawPath = String(raw.path ?? "").trim();
  if (format !== "generic-jsonl" && !rawPath) return null;
  const name = String(raw.name || "").trim() || id;
  const rawColor = String(raw.color || "").trim();
  const color = HEX_COLOR_RE.test(rawColor) ? rawColor : "#6b7280";
  return {
    id,
    name,
    format,
    path: rawPath,
    color,
    enabled: raw.enabled !== false,
  };
}

export function listCustomTrackingAgents(settings, opts = {}) {
  const raw = Array.isArray(settings?.customTrackingAgents) ? settings.customTrackingAgents : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const norm = normalizeCustomTrackingEntry(item, opts);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

export function syncCustomTrackingRegistry(entries = [], opts = {}) {
  for (const id of REGISTERED_TRACKING_IDS) {
    delete AGENTS[id];
    const idx = AGENT_ORDER.indexOf(id);
    if (idx >= 0) AGENT_ORDER.splice(idx, 1);
    unregisterAgentCapability(id);
  }
  REGISTERED_TRACKING_IDS.clear();

  const seen = new Set();
  const registered = [];
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = normalizeCustomTrackingEntry(raw, opts);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    REGISTERED_TRACKING_IDS.add(entry.id);
    const displayPath = entry.path || defaultCustomTrackingDir(entry.id, opts);
    AGENTS[entry.id] = {
      id: entry.id,
      name: entry.name,
      short: entry.name.slice(0, 6),
      glyph: "•",
      color: entry.color,
      soft: `color-mix(in srgb, ${entry.color} 13%, transparent)`,
      where: [displayPath, entry.name],
      deep: "obsidian",
      customTracking: true,
      customTrackingFormat: entry.format,
      customTrackingPath: entry.path,
      trackingOnly: true,
    };
    if (!AGENT_ORDER.includes(entry.id)) AGENT_ORDER.push(entry.id);
    registerAgentCapability(entry.id, {
      delegate: false,
      runnerKind: "none",
      acp: false,
      desktopHandoffOnly: false,
      terminalHandoff: false,
      continueInApp: false,
      permissionControl: false,
      archiveDetection: false,
      modelCatalog: false,
      sessionLinkScheme: "obsidian",
      customTracking: true,
    });
    registered.push(entry);
  }
  return registered;
}
