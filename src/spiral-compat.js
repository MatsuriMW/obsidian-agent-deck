// Agent Deck — optional runtime compatibility adapter for Nautilus Spiral (`nautilus-spiral`).

import fs from "node:fs";
import path from "node:path";
import { vaultConfigDir } from "./host-bridge.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

const fsp = fs.promises;

const SPIRAL_PLUGIN_ID = "nautilus-spiral";

function getSpiralPlugin(app) {
  return app?.plugins?.plugins?.[SPIRAL_PLUGIN_ID] || null;
}

export function isSpiralInstalled(app) {
  return Boolean(getSpiralPlugin(app));
}

export function readSpiralDayCutoff(app) {
  const spiral = getSpiralPlugin(app);
  const cutoff = spiral?.api?.dayCutoff?.() ?? spiral?.journalDayCutoff?.() ?? spiral?.settings?.dayCutoff;
  return Number.isFinite(cutoff) && cutoff >= 0 && cutoff < 24 ? cutoff : null;
}

export function parseSpiralFixedEvents(app, text) {
  const spiral = getSpiralPlugin(app);
  try {
    const items = spiral?.api?.parseJournal?.(text);
    return Array.isArray(items) ? items.filter((item) => item?.kind === "event") : [];
  } catch {
    return [];
  }
}

export function canSpiralRenderProgress(app) {
  const spiral = getSpiralPlugin(app);
  return Boolean(
    spiral
    && spiral.settings
    && typeof spiral.lineStatus === "function"
    && spiral.settings.lineProgress !== false
    && spiral.settings.showAi !== false,
  );
}

export function readSpiralLineStatus(app, rawLine, link = undefined) {
  const spiral = getSpiralPlugin(app);
  try {
    return link === undefined ? spiral?.lineStatus?.(rawLine) ?? null : spiral?.lineStatus?.(rawLine, link) ?? null;
  } catch {
    return null;
  }
}

export function readSpiralJournalPolicy(app) {
  const spiral = getSpiralPlugin(app);
  return typeof spiral?.getOwnJournalPolicy === "function" ? spiral.getOwnJournalPolicy() : null;
}

export async function pushSpiralJournalPolicy(app, policy, { from = "agent-deck" } = {}) {
  const spiral = getSpiralPlugin(app);
  try {
    await spiral?.applySharedJournalPolicy?.(policy, { from });
  } catch { /* peer sync best-effort */ }
}

export async function setSpiralAgentBarVisible(plugin, visible, { backup = false } = {}) {
  let changed = false;
  if (resolveKernelContext(plugin).host?.vaultPath) {
    const dataPath = path.join(resolveKernelContext(plugin).host.vaultPath, vaultConfigDir(resolveKernelContext(plugin).host.app), "plugins", SPIRAL_PLUGIN_ID, "data.json");
    let data = null;
    try { data = JSON.parse(await fsp.readFile(dataPath, "utf8")); } catch { /* not installed */ }
    if (data && data.agentStatus !== visible) {
      if (backup) {
        try { await fsp.copyFile(dataPath, `${dataPath}.agent-deck-backup-${Date.now()}`); } catch { /* best-effort */ }
      }
      data.agentStatus = visible;
      try {
        await fsp.writeFile(dataPath, JSON.stringify(data, null, 1), "utf8");
        changed = true;
      } catch { /* keep going */ }
    }
  }
  const naut = getSpiralPlugin(resolveKernelContext(plugin).host?.app);
  if (naut?.settings) {
    if (naut.settings.agentStatus !== visible) changed = true;
    naut.settings.agentStatus = visible;
    try { await naut.saveData?.(naut.settings); } catch { /* best-effort */ }
    try { naut.tickAgents?.(); } catch { /* the bar may not be built yet */ }
  }
  return { changed };
}
