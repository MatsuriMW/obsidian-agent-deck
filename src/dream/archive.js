// Dreaming vault archival, restoration, legacy migration, and bulk entry import.
import { memoryPaths } from "../data-paths.js";
import { ensureVaultFolder } from "../notes/updates.js";
import { ensureMemoryBase, memoryEntries, memoryId } from "./entries.js";
import { renderOverview } from "../memory/store.js";
import { parseLocalDateMs } from "../core/memory-query-core.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import {
  appendDreamLog,
  clearDreamConflictEdges,
  listDreamArchivedPaths,
  listDreamEntryPaths,
  loadDreamEntries,
  moveDreamVaultFile,
  readDreamFile,
  syncDreamOverview,
  writeDreamEntry,
  writeDreamFile,
} from "./store.js";

/** @param {any} dream @param {{ days?: number, dryRun?: boolean, nowMs?: number, excludePaths?: any }} [opts] */
export async function archiveDeprecatedDreamEntries(dream, { days, dryRun = false, nowMs = Date.now(), excludePaths = null } = {}) {
  if (!dream.storeMode) throw new Error(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const thresholdDays = Number.isFinite(Number(days))
    ? Math.max(0, Number(days))
    : Math.max(0, Number(dream.cfg?.archiveAfterDays ?? 30));
  const entries = await loadDreamEntries(dream);
  const skipped = excludePaths instanceof Set ? excludePaths : new Set(Array.isArray(excludePaths) ? excludePaths : []);
  const candidates = entries.filter((e) => {
    if (!e || skipped.has(e.path)) return false;
    if (e.revisionAppliedAt || (e.state !== "已被替代" && e.state !== "已拒绝")) return false;
    if (thresholdDays === 0) return true;
    const ageDate = /^\d{4}-\d{2}-\d{2}$/.test(String(e.statusAt || "")) ? e.statusAt : e.date;
    const ageMs = parseLocalDateMs(ageDate);
    if (!Number.isFinite(ageMs)) return false;
    const ageDays = (nowMs - ageMs) / 86400000;
    return Number.isFinite(ageDays) && ageDays >= thresholdDays;
  });
  if (!candidates.length || dryRun) {
    return { checked: entries.length, archived: candidates.length, paths: candidates.map((e) => e.path), dryRun };
  }
  const taken = new Set((await listDreamArchivedPaths(dream)).map((p) => p.split("/").pop().replace(/\.md$/i, "").toLowerCase()));
  const moved = [];
  const logItems = [];
  dream._suppressWatch = true;
  try {
    await ensureVaultFolder(resolveKernelContext(dream.plugin).host.app, dream.archiveDir);
    for (const entry of candidates) {
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(entry.path);
      if (!file) continue;
      await clearDreamConflictEdges(dream, entry.path);
      const base = entry.path.split("/").pop().replace(/\.md$/i, "");
      let targetBase = base;
      for (let n = 2; taken.has(targetBase.toLowerCase()); n++) targetBase = `${base}-${n}`;
      taken.add(targetBase.toLowerCase());
      const nextPath = `${dream.archiveDir}/${targetBase}.md`;
      await moveDreamVaultFile(dream, file, nextPath);
      moved.push({ from: entry.path, to: nextPath, id: entry.id, text: entry.text });
      logItems.push(`${entry.id}: ${entry.path} → ${nextPath}`);
    }
    if (moved.length > 0) {
      dream.invalidateContextCache();
      await ensureMemoryBase(dream);
      await syncDreamOverview(dream);
      await appendDreamLog(dream, {
        action: "Archive",
        summary: `归档 ${moved.length} 条超期失效记忆至 ${dream.archiveDir}（阈值 ${thresholdDays} 天）`,
        items: logItems,
      });
    }
    return { checked: entries.length, archived: moved.length, paths: moved.map((m) => m.to), dryRun: false };
  } finally {
    dream._suppressWatch = false;
  }
}

export async function restoreArchivedDreamEntry(dream, archivePath, { reactivate = false } = {}) {
  if (!dream.storeMode) throw new Error(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const p = String(archivePath || "");
  if (!p.startsWith(`${dream.archiveDir}/`)) throw new Error(t("只能恢复归档目录中的记忆文件"));
  const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(p);
  if (!file) throw new Error(t("找不到要恢复的归档记忆"));
  const taken = new Set((await listDreamEntryPaths(dream)).map((x) => x.split("/").pop().replace(/\.md$/i, "").toLowerCase()));
  const base = p.split("/").pop().replace(/\.md$/i, "");
  let targetBase = base;
  for (let n = 2; taken.has(targetBase.toLowerCase()); n++) targetBase = `${base}-${n}`;
  const nextPath = `${dream.dir}/${targetBase}.md`;
  dream._suppressWatch = true;
  try {
    await moveDreamVaultFile(dream, file, nextPath);
    if (reactivate) await dream.setEntryState(nextPath, "有效");
    dream.invalidateContextCache();
    await syncDreamOverview(dream);
    await appendDreamLog(dream, {
      action: "Restore",
      summary: `从归档恢复记忆 ${targetBase}${reactivate ? "（重新激活为有效）" : ""}`,
      items: [`${p} → ${nextPath}`],
    });
    return { restored: true, from: p, to: nextPath };
  } finally {
    dream._suppressWatch = false;
  }
}

export async function migrateDreamToStore(dream) {
  if (dream.storeMode) return 0;
  const text = await readDreamFile(dream, dream.memoryPath);
  const legacy = memoryEntries(text).filter((e) => e.kind);
  const known = new Set((await loadDreamEntries(dream)).map((e) => e.id));
  let added = 0;
  for (const e of legacy) {
    if (known.has(e.id)) continue;
    const sources = [...e.body.matchAll(/^ {2}- 来源：(.*)$/gm)].map((m) => m[1].trim());
    await writeDreamEntry(dream, { id: e.id, kind: e.kind, text: e.text }, sources, e.state);
    added++;
  }
  const norm = String(text || "").replace(/\r\n/g, "\n");
  const lines = norm.split("\n");
  const first = legacy.length ? Math.min(...legacy.map((e) => e.line)) : lines.length;
  // 前言只留人工内容：顺手清掉条目搬走后变成孤儿的日期小标题。
  const preamble = lines.slice(0, first).filter((l) => !/^## \d{4}-\d{2}-\d{2}T/.test(l)).join("\n").trimEnd();
  const rest = preamble || "# Agent Deck 长期记忆";
  dream.cfg.store = "files";
  await resolveKernelContext(dream.plugin).host.saveSettings();
  const overview = renderOverview(rest, await loadDreamEntries(dream));
  await writeDreamFile(dream, dream.memoryPath, overview ?? rest);
  return added;
}

export async function importDreamEntries(dream, entries = []) {
  if (!dream.storeMode) await migrateDreamToStore(dream);
  const existing = await loadDreamEntries(dream);
  const known = new Set(existing.map((e) => e.id));
  let added = 0, skipped = 0;
  for (const item of entries || []) {
    if (!item || !item.text) continue;
    const id = item.id || memoryId(item.text);
    if (known.has(id)) { skipped++; continue; }
    known.add(id);
    const sources = Array.isArray(item.sources) ? item.sources : [];
    await writeDreamEntry(dream, { ...item, id }, sources, item.state || "有效");
    added++;
  }
  await syncDreamOverview(dream);
  const basePath = memoryPaths(dream.dir).memoryBase;
  await ensureMemoryBase(dream);
  return { added, skipped, dir: dream.dir, basePath };
}
