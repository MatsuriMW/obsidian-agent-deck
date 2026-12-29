// Pure display labels, host filter matching, and choice collection helpers
// for read-only SSH remote agent tracking.

import { AGENTS } from "../constants.js";
import { REMOTE_AGENT_SPECS, listRemoteHosts, normalizeRemoteHostId } from "./config.js";

/** Return the display label for a supported remote tracking agent ID. */
export function remoteAgentLabel(id) {
  const spec = REMOTE_AGENT_SPECS.find((s) => s.id === id);
  return AGENTS[id]?.name || spec?.shortLabel || id;
}

/** Resolve human-readable display label for a remote host ID. */
export function remoteHostLabel(hostId, settings = null) {
  const clean = normalizeRemoteHostId(hostId);
  if (!clean) return "";
  const hit = listRemoteHosts(settings).find((h) => h.id === clean);
  return hit?.label || hit?.host || clean;
}

/** Match an item/session/row against a host filter (`null`/`"all"` = all, `""`/`"local"` = local only, else exact `hostId`). */
export function matchesHostFilter(item, filter) {
  if (filter === null || filter === undefined || filter === "all") return true;
  const rh = item?.remoteHost || "";
  if (filter === "" || filter === "local") return !rh;
  return rh === filter;
}

/** Collect deduplicated remote host IDs from configured settings and observed data items. */
export function collectHostChoices(settings, items = []) {
  const seen = new Set();
  const out = [];
  for (const h of listRemoteHosts(settings)) {
    if (!seen.has(h.id)) {
      seen.add(h.id);
      out.push(h.id);
    }
  }
  for (const item of items || []) {
    const id = item?.remoteHost;
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Format a project label with `<Host>:` prefix when backed by a remote host. */
export function formatHostProjectLabel(hostId, projectName, settings = null) {
  const base = String(projectName || "");
  if (!hostId) return base;
  const prefix = remoteHostLabel(hostId, settings);
  return prefix && base ? `${prefix}:${base}` : (prefix || base);
}
