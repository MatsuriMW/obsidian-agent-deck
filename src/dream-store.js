// Dreaming vault store CRUD, state transitions, overview sync, and archival.
import { compactStringDigest } from "./infra/platform.js";
import { memoryPaths } from "./data-paths.js";
import { vaultEntry } from "./host/host-bridge.js";
import { ensureVaultFolder } from "./note-updates.js";
import { frontmatterEnd } from "./core/outline.js";
import { MEMORY_LABELS as LABELS, applyGlossaryProposal, ensureMemoryBase, memoryEntries, memoryId, updateReviewedEntry, validateLearningSource } from "./dream-entries.js";
import { STATE_TO_STATUS, appendFrontmatterLinks, appendMemoryLogContent, deriveProvenance, isMemoryEntryFile, memoryFileName, memoryIdOf, memoryRevision, parseMemoryFile, projectMemoryRevisions, reconcileMemoryFile, removeFrontmatterLinks, renderMemoryIndex, renderMemoryProfileNote, renderOverview, serializeMemoryFile, yamlStr } from "./memory-store.js";
import { extractSourceNotes, matchConceptLinks, normalizeLinkName } from "./memory-graph.js";
import { isMemoryCurrent, isPrivateFrontmatter, isProposedMemory, memoryDomainName, memoryProjectKey, normalizeProjectKey, parseLocalDateMs } from "./core/memory-query-core.js";
import { t } from "./i18n.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export async function readDreamFile(dream, p) {
  const file = vaultEntry(resolveKernelContext(dream.plugin).host.app.vault, p);
  return file ? resolveKernelContext(dream.plugin).host.app.vault.read(file) : "";
}

export async function writeDreamFile(dream, p, text) {
  const vault = resolveKernelContext(dream.plugin).host.app.vault;
  const file = vaultEntry(vault, p);
  if (file) return vault.modify(file, text);
  const parts = p.split("/");
  parts.pop();
  if (parts.length) await ensureVaultFolder(resolveKernelContext(dream.plugin).host.app, parts.join("/"));
  return vault.create(p, text);
}

export async function moveDreamVaultFile(dream, file, nextPath) {
  const parent = nextPath.split("/").slice(0, -1).join("/");
  if (parent) await ensureVaultFolder(resolveKernelContext(dream.plugin).host.app, parent);
  if (typeof resolveKernelContext(dream.plugin).host.app.fileManager?.renameFile === "function") {
    await resolveKernelContext(dream.plugin).host.app.fileManager.renameFile(file, nextPath);
    return;
  }
  if (typeof resolveKernelContext(dream.plugin).host.app.vault.rename === "function") {
    await resolveKernelContext(dream.plugin).host.app.vault.rename(file, nextPath);
    return;
  }
  const latestRaw = await resolveKernelContext(dream.plugin).host.app.vault.read(file);
  await writeDreamFile(dream, nextPath, latestRaw);
  if (typeof resolveKernelContext(dream.plugin).host.app.vault.trash === "function") await resolveKernelContext(dream.plugin).host.app.vault.trash(file, false);
}

export async function listDreamEntryPaths(dream) {
  const folder = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(dream.dir);
  return (folder?.children || [])
    .map((c) => String(c?.path || ""))
    .filter(isMemoryEntryFile);
}

export async function listDreamArchivedPaths(dream) {
  const folder = vaultEntry(resolveKernelContext(dream.plugin).host.app.vault, dream.archiveDir);
  return (folder?.children || [])
    .map((c) => String(c?.path || ""))
    .filter((p) => /\.md$/i.test(p));
}

export async function loadDreamEntries(dream) {
  const out = [];
  for (const path of await listDreamEntryPaths(dream)) {
    try {
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
      const raw = file ? await resolveKernelContext(dream.plugin).host.app.vault.read(file) : "";
      const parsed = parseMemoryFile(raw);
      if (parsed && isPrivateFrontmatter(raw)) parsed.private = true;
      if (parsed) out.push({ ...parsed, path });
    } catch (e) { console.error("[agent-deck] 读取记忆失败", path, e); }
  }
  return projectMemoryRevisions(out);
}

export async function loadDreamArchivedEntries(dream) {
  const out = [];
  for (const path of await listDreamArchivedPaths(dream)) {
    try {
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
      const parsed = file ? parseMemoryFile(await resolveKernelContext(dream.plugin).host.app.vault.read(file)) : null;
      if (parsed) out.push({ ...parsed, path, archived: true });
    } catch (e) { console.error("[agent-deck] 读取已归档记忆失败", path, e); }
  }
  return out;
}

/** @param {any} dream @param {any[]} [sources] @param {any[]} [_evidence] */
export function resolveDreamSourceNotes(dream, sources = [], _evidence = []) {
  const links = extractSourceNotes(sources);
  const cache = resolveKernelContext(dream.plugin).host.app.metadataCache;
  if (typeof cache?.getFirstLinkpathDest !== "function") return links;
  return links.filter((lnk) => {
    const inner = String(lnk || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
    return Boolean(inner && cache.getFirstLinkpathDest(inner, ""));
  });
}

export function inferDreamProjectName(dream, text = "", evidence = []) {
  for (const s of evidence || []) {
    const m = /\[\[(?:areas|projects)\/([^\]|/#]+)/i.exec(String(s));
    if (m && !/^[0-9a-f-]{16,}$/i.test(m[1])) return m[1];
  }
  const knownProjects = Object.keys(resolveKernelContext(dream.plugin).host.settings?.projectFolders || {});
  if (!knownProjects.length) return "";
  const low = String(text || "").toLowerCase();
  const normText = normalizeProjectKey(text);
  return knownProjects.find((kp) => {
    if (!kp) return false;
    const nkp = normalizeProjectKey(kp);
    return low.includes(kp.toLowerCase()) || (nkp.length >= 3 && normText.includes(nkp));
  }) || "";
}

export async function writeDreamEntry(dream, memory, evidence = [], state = "有效") {
  const taken = new Set((await listDreamEntryPaths(dream)).map((p) => p.split("/").pop().replace(/\.md$/i, "").toLowerCase()));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(memory.date || "")) ? memory.date : new Date().toISOString().slice(0, 10);
  const name = memoryFileName({
    date,
    text: memory.text,
    shortTitle: memory.shortTitle || "",
    preferShort: memory.preferShort !== false,
    taken,
  });
  const inferredProject = String(memory.project || "").trim()
    || (memory.scopePending ? "" : inferDreamProjectName(dream, memory.text, evidence));
  const supersedes = Array.isArray(memory.supersedes) ? memory.supersedes : (Array.isArray(memory.replaces) ? memory.replaces : []);
  const catalog = (!memory.concepts?.length || (!memory.projectLink && inferredProject)) ? dream.buildConceptCatalog() : null;
  const autoGraph = catalog ? matchConceptLinks(memory.text, catalog, { max: 3, strictAuto: true, projectName: inferredProject }) : { concepts: [], projectLink: "" };
  const concepts = (Array.isArray(memory.concepts) && memory.concepts.length) ? memory.concepts : autoGraph.concepts;
  const projectLink = memory.projectLink || autoGraph.projectLink || "";
  const sourceNotes = (Array.isArray(memory.sourceNotes) && memory.sourceNotes.length) ? memory.sourceNotes : resolveDreamSourceNotes(dream, evidence);
  await writeDreamFile(dream, `${dream.dir}/${name}.md`, serializeMemoryFile({
    id: memory.id,
    kind: memory.kind,
    text: memory.text,
    description: memory.description || "",
    state,
    status: memory.status || STATE_TO_STATUS[state] || "active",
    date,
    eventDate: /^\d{4}-\d{2}-\d{2}$/.test(String(memory.eventDate || "")) ? memory.eventDate : "",
    sources: evidence,
    sourceNotes,
    concepts,
    extends: Array.isArray(memory.extends) ? memory.extends : [],
    projectLink,
    conflictsWith: Array.isArray(memory.conflictsWith) ? memory.conflictsWith : [],
    supersedes,
    supersededBy: memory.supersededBy || "",
    revisionTargets: memory.revisionTargets || [],
    glossaryTerm: memory.glossaryTerm,
    glossaryPath: memory.glossaryPath,
    glossaryBefore: memory.glossaryBefore,
    evidence,
    project: inferredProject,
    appliesTo: memory.appliesTo || "",
    domain: memory.domain || "",
    scopePending: memory.scopePending,
    tags: Array.isArray(memory.tags) ? memory.tags : [],
    provenance: memory.provenance || deriveProvenance(evidence),
    generatedBy: memory.generatedBy || "dream",
    verified: Boolean(memory.verified),
    verifiedBy: memory.verifiedBy || (memory.verified ? "human:user" : ""),
    verifiedAt: memory.verifiedAt || "",
    alwaysInject: Boolean(memory.alwaysInject),
    verdict: memory.verdict || "",
    validFrom: memory.validFrom || (memory.kind === "preference" ? date : ""),
    validUntil: memory.validUntil || "",
    staleAfter: memory.staleAfter || "",
    private: Boolean(memory.private),
    scope: memory.scope || "",
    audience: Array.isArray(memory.audience) ? memory.audience : [],
  }));
  dream.invalidateContextCache();
  return `${dream.dir}/${name}.md`;
}

export async function reconcileDreamEntryFile(dream, file) {
  if (!file || !dream.isEntryPath(file.path) || !resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(file.path)) return false;
  try {
    const raw = await resolveKernelContext(dream.plugin).host.app.vault.read(file);
    const next = reconcileMemoryFile(raw);
    if (!next || next === raw) return false;
    await resolveKernelContext(dream.plugin).host.app.vault.modify(file, next);
    dream.invalidateContextCache();
    return true;
  } catch (e) {
    if (e?.code === "ENOENT" || /\bENOENT\b/i.test(String(e?.message || ""))) return false;
    throw e;
  }
}

export async function setDreamEntryState(dream, path, state, { supersededBy = "", expected = null } = {}) {
  const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return false;
  const raw = await resolveKernelContext(dream.plugin).host.app.vault.read(file);
  const entry = parseMemoryFile(raw);
  if (!entry || (expected && memoryRevision(entry, { evidence: true }) !== memoryRevision(expected, { evidence: true }))) return false;
  if (state === "有效" && entry.scopePending) return false;
  if (state === "有效" && isProposedMemory(entry) && entry.generatedBy === "dream-learning"
    && !await validateLearningSource(dream, entry)) return false;
  if (state === "有效" && isProposedMemory(entry) && entry.revisionTargets.length) {
    const eligible = (await loadDreamEntries(dream)).filter((target) =>
      isMemoryCurrent(target) && memoryProjectKey(target) === memoryProjectKey(entry));
    const versions = new Set(eligible.map(memoryRevision));
    if (entry.revisionTargets.some((target) => !versions.has(target))) return false;
  }
  if (state === "有效" && isProposedMemory(entry) && entry.glossaryTerm
    && !await applyGlossaryProposal(dream, entry)) return false;
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const afterFm = frontmatterEnd(lines, { requireClosed: true });
  if (!afterFm) return false;
  const origFm = lines.slice(1, afterFm - 1);
  const kindLine = origFm.find((l) => /^kind:/.test(l)) || "";
  const kindVal = kindLine.split(":").slice(1).join(":").trim();
  const prevVerifiedAt = (origFm.find((l) => /^verified_at:/.test(l)) || "").split(":").slice(1).join(":").trim();
  const today = new Date().toISOString().slice(0, 10);
  const nextStatus = STATE_TO_STATUS[state] || "active";
  const stripRe = /^(?:status|status_at|verified|verified_by|verified_at|superseded_by)(?:\s*:|$)/;
  const dropConflictBlock = state === "已被替代" || state === "已拒绝";
  const fm = [];
  let inConflicts = false;
  for (const l of origFm) {
    if (!l.trim()) continue;
    const km = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(l);
    if (km) {
      inConflicts = dropConflictBlock && km[1] === "conflicts_with";
      if (inConflicts) continue;
    } else if (inConflicts && /^\s+-\s+/.test(l)) {
      continue;
    } else {
      inConflicts = false;
    }
    if (!stripRe.test(l) && !(kindVal === "pattern" && /^verdict:/.test(l))) fm.push(l);
  }
  const upsert = (key, line) => {
    const idx = fm.findIndex((l) => l.startsWith(`${key}:`));
    if (idx >= 0) fm[idx] = line;
    else fm.push(line);
  };
  upsert("state", `state: ${state}`);
  upsert("status", `status: ${nextStatus}`);
  if (state === "有效") {
    fm.push("verified: true");
    fm.push("verified_by: human:user");
    fm.push(`verified_at: ${prevVerifiedAt || (entry.glossaryTerm ? new Date().toISOString() : today)}`);
    if (entry.revisionTargets.length && !entry.revisionAppliedAt) fm.push(`revision_applied_at: ${new Date().toISOString()}`);
    if (kindVal === "pattern") fm.push("verdict: confirmed");
  } else if (state === "已被替代") {
    fm.push(`status_at: ${today}`);
    if (supersededBy) fm.push(`superseded_by: ${yamlStr(supersededBy)}`);
    if (kindVal === "pattern") fm.push("verdict: refuted");
  } else if (state === "已拒绝") {
    fm.push(`status_at: ${today}`);
    if (kindVal === "pattern") fm.push("verdict: refuted");
  }
  const out = ["---", ...fm, "---", ...lines.slice(afterFm)].join("\n");
  if (out === raw) return false;
  if (!await updateReviewedEntry(dream, file, raw, out)) return false;
  dream.invalidateContextCache();
  if (state === "已被替代" || state === "已拒绝") {
    await clearDreamConflictEdges(dream, path);
  }
  return true;
}

export async function appendDreamLog(dream, { action = "Update", summary = "", items = [], date = "" } = {}) {
  if (!dream.storeMode || !summary) return false;
  try {
    const logPath = memoryPaths(dream.dir).memoryLog;
    const cur = await readDreamFile(dream, logPath);
    const next = appendMemoryLogContent(cur, { date, action, summary, items });
    if (next && next !== cur) await writeDreamFile(dream, logPath, next);
    return true;
  } catch (e) {
    console.error("[agent-deck] 写入记忆变更日志失败", e);
    return false;
  }
}

export async function addDreamEntryLinks(dream, path, field, links = []) {
  const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return false;
  const raw = await resolveKernelContext(dream.plugin).host.app.vault.read(file);
  const next = appendFrontmatterLinks(raw, field, links);
  if (!next || next === raw) return false;
  await resolveKernelContext(dream.plugin).host.app.vault.modify(file, next);
  dream.invalidateContextCache();
  return true;
}

export async function clearDreamConflictEdges(dream, targetPath, peerPaths = null) {
  const p = String(targetPath || "").trim();
  if (!p) return 0;
  const withoutExt = p.replace(/\.md$/i, "");
  const shortName = withoutExt.split("/").pop();
  const targets = [...new Set([withoutExt, shortName, `[[${withoutExt}]]`, `[[${shortName}]]`].filter(Boolean))];
  let cleared = 0;
  const candidates = Array.isArray(peerPaths) ? peerPaths : await listDreamEntryPaths(dream);
  for (const peerPath of candidates) {
    if (!peerPath || peerPath === p) continue;
    const peerFile = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(peerPath);
    if (!peerFile) continue;
    const raw = await resolveKernelContext(dream.plugin).host.app.vault.read(peerFile);
    const next = removeFrontmatterLinks(raw, "conflicts_with", targets);
    if (!next || next === raw) continue;
    await resolveKernelContext(dream.plugin).host.app.vault.modify(peerFile, next);
    cleared++;
  }
  if (cleared > 0) dream.invalidateContextCache();
  return cleared;
}

export async function updateDreamEntry(dream, path, patch = {}) {
  const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return false;
  const raw = await resolveKernelContext(dream.plugin).host.app.vault.read(file);
  const cur = parseMemoryFile(raw);
  if (!cur || (patch.expected && memoryRevision(cur, { evidence: true }) !== memoryRevision(patch.expected, { evidence: true }))) return false;
  if (isProposedMemory(cur) && (cur.revisionTargets.length || cur.glossaryTerm) && patch.verified === true) return false;
  const nextText = patch.text !== undefined ? String(patch.text).replace(/[\r\n]+/g, " ").trim() : cur.text;
  if (!nextText) return false;
  const nextKind = patch.kind && Object.hasOwn(LABELS, patch.kind) ? patch.kind : cur.kind;
  const nextState = patch.state !== undefined ? patch.state : cur.state;
  const nextProject = patch.project !== undefined ? String(patch.project || "").trim() : cur.project;
  const clearScope = patch.verified === true && (Boolean(String(patch.project || "").trim()) || (!nextProject && patch.shareAcrossProjects === true));
  if (cur.scopePending && patch.verified === true && !clearScope) return false;
  const nextDescription = patch.description !== undefined ? String(patch.description || "").replace(/[\r\n]+/g, " ").trim() : (cur.description || "");
  const nextTags = patch.tags !== undefined ? (Array.isArray(patch.tags) ? patch.tags : String(patch.tags || "").split(/[,，]/).map((s) => s.trim()).filter(Boolean)) : cur.tags;
  let nextConcepts = cur.concepts;
  if (patch.concepts !== undefined) {
    const rawList = Array.isArray(patch.concepts)
      ? patch.concepts
      : String(patch.concepts || "").split(/[,，]/);
    const seenC = new Set();
    nextConcepts = rawList
      .map((c) => normalizeLinkName(c))
      .filter((name) => {
        const lk = name.toLowerCase();
        if (!name || seenC.has(lk)) return false;
        seenC.add(lk);
        return true;
      })
      .map((name) => `[[${name}]]`);
  }
  let nextProjectLink = cur.projectLink;
  if (patch.projectLink !== undefined) {
    nextProjectLink = String(patch.projectLink || "").trim();
  } else if (patch.project !== undefined && nextProject !== cur.project) {
    if (!nextProject) {
      nextProjectLink = "";
    } else {
      const catalog = dream.buildConceptCatalog();
      const auto = catalog ? matchConceptLinks("", catalog, { max: 0, strictAuto: true, projectName: nextProject }) : { projectLink: "" };
      nextProjectLink = auto.projectLink || "";
    }
  }
  const contentChanged = nextText !== cur.text || nextKind !== cur.kind || nextProject !== cur.project || nextProjectLink !== cur.projectLink;
  const nextVerified = patch.verified !== undefined ? Boolean(patch.verified) : (cur.verified && !contentChanged);
  const nextAlwaysInject = patch.alwaysInject !== undefined ? Boolean(patch.alwaysInject) : Boolean(cur.alwaysInject);
  const today = new Date().toISOString().slice(0, 10);
  const nextStatusAt = (nextState === "已被替代" || nextState === "已拒绝") ? (cur.statusAt || today) : "";
  const out = serializeMemoryFile({
    id: nextText === cur.text ? cur.id : memoryIdOf(nextText),
    kind: nextKind,
    text: nextText,
    description: nextDescription,
    state: nextState,
    status: (patch.state !== undefined || nextVerified === true) ? "" : (cur.status || ""),
    statusAt: nextStatusAt,
    date: cur.date,
    eventDate: patch.eventDate !== undefined ? String(patch.eventDate || "") : cur.eventDate,
    sources: cur.sources,
    sourceNotes: cur.sourceNotes,
    concepts: nextConcepts,
    extends: patch.extends !== undefined ? (Array.isArray(patch.extends) ? patch.extends : []) : cur.extends,
    projectLink: nextProjectLink,
    conflictsWith: cur.conflictsWith,
    supersedes: cur.supersedes,
    supersededBy: cur.supersededBy,
    revisionTargets: cur.revisionTargets,
    revisionAppliedAt: cur.revisionAppliedAt,
    glossaryTerm: cur.glossaryTerm,
    glossaryPath: cur.glossaryPath,
    glossaryBefore: cur.glossaryBefore,
    project: nextProject,
    appliesTo: patch.shareAcrossProjects === true && !nextProject ? "" : cur.appliesTo,
    domain: patch.domain === undefined ? cur.domain : memoryDomainName(patch.domain),
    scopePending: cur.scopePending && !clearScope,
    tags: nextTags,
    provenance: cur.provenance,
    generatedBy: cur.generatedBy,
    verified: nextVerified,
    verifiedBy: nextVerified ? (cur.verifiedBy || "human:user") : "",
    verifiedAt: nextVerified ? (cur.verifiedAt || today) : "",
    alwaysInject: nextAlwaysInject,
    verdict: cur.verdict,
    validFrom: cur.validFrom,
    validUntil: cur.validUntil,
    staleAfter: cur.staleAfter,
    private: cur.private,
    scope: patch.scope !== undefined ? String(patch.scope || "") : (cur.scope || ""),
    audience: patch.audience !== undefined ? (Array.isArray(patch.audience) ? patch.audience : []) : (cur.audience || []),
  });
  if (out === raw) return false;
  if (!await updateReviewedEntry(dream, file, raw, out)) return false;
  dream.invalidateContextCache();
  if (nextState === "已被替代" || nextState === "已拒绝") {
    await clearDreamConflictEdges(dream, path);
  }
  return true;
}

// Upgrade an unmarked legacy projection only when its exact contents are reproducible.
async function refreshProjection(dream, path, render) {
  const host = resolveKernelContext(dream.plugin).host;
  const vault = host.app.vault;
  const file = vaultEntry(vault, path);
  const marked = body => body + "<!-- ad:projection " + compactStringDigest(body) + " -->\n";
  if (!file) {
    await ensureVaultFolder(host.app, path.slice(0, path.lastIndexOf("/")));
    await vault.create(path, marked(render()));
    return;
  }
  const current = await vault.read(file);
  const stamp = /由插件生成（([^）]+)）/.exec(current)?.[1];
  const expected = stamp && render(stamp);
  if (expected && current === marked(expected)) return;
  const body = current.replace(/<!-- ad:projection [\w:]+ -->\n$/, "");
  const warn = () => host.notice?.(t("文件已修改或无法确认归属，已保留原文：{paths}", { paths: path }));
  if (current !== expected && current !== marked(body)) return warn();
  const next = marked(current === expected ? expected : render());
  await vault.process(file, raw => {
    if (raw === current) return next;
    warn();
    return raw;
  });
}

export async function syncDreamOverview(dream) {
  if (resolveKernelContext(dream.plugin).host.settings.dataMigration) return readDreamFile(dream, dream.memoryPath);
  const entries = await loadDreamEntries(dream);
  const paths = memoryPaths(dream.dir);
  try {
    await refreshProjection(dream, paths.memoryIndex, at => renderMemoryIndex(entries, at));
    await refreshProjection(dream, paths.memoryProfile, at => renderMemoryProfileNote(entries, { at, hitStats: dream.cfg?.hitStats }));
  } catch (e) { console.error("[agent-deck] 写记忆索引或常驻画像失败", e); }
  const current = await readDreamFile(dream, dream.memoryPath);
  const next = renderOverview(current, entries);
  if (next == null) throw new Error(t("长期记忆笔记的生成区块标记不完整，请先修复标记"));
  if (next !== current) await writeDreamFile(dream, dream.memoryPath, next);
  return next;
}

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
