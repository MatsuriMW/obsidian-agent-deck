// Mirror manifest validation, rejected-frame retry state, path collision resolution,
// and wire/disk serialization for read-only SSH remote agent tracking.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPathInsideDir, sanitizeWinPathSegment } from "./infra/platform.js";
import {
  MAX_SAFE_REL_LEN,
  REJECTED_RETRY_STEPS_MS,
  REMOTE_AGENT_SET,
  REMOTE_MANIFEST_VERSION,
  REMOTE_SQLITE_AGENTS,
  inspectDirPresence,
  isSafeRelPath,
} from "./remote-ssh-config.js";

const CASE_INSENSITIVE_CACHE = new Map();

/** Detect whether the filesystem backing `dir` folds filename case (Windows, default macOS APFS/HFS+, etc.). */
export function isCaseInsensitiveDir(dir, platform = process.platform) {
  if (platform === "win32") return true;
  let probeDir = dir ? path.resolve(dir) : os.tmpdir();
  let st = null;
  while (probeDir) {
    try {
      st = fs.statSync(probeDir);
      if (st.isDirectory()) break;
    } catch { /* walk up */ }
    const parent = path.dirname(probeDir);
    if (parent === probeDir) break;
    probeDir = parent;
  }
  if (!st || !st.isDirectory()) return platform === "darwin";
  const cacheKey = `${st.dev}:${probeDir}`;
  if (CASE_INSENSITIVE_CACHE.has(cacheKey)) return CASE_INSENSITIVE_CACHE.get(cacheKey);
  const rand = crypto.randomBytes(4).toString("hex");
  const lower = path.join(probeDir, `.ad-case-${process.pid}-${rand}-a`);
  const upper = path.join(probeDir, `.ad-case-${process.pid}-${rand}-A`);
  let result = platform === "darwin";
  let created = false;
  try {
    fs.writeFileSync(lower, "");
    created = true;
    const stL = fs.lstatSync(lower);
    let stU = null;
    try { stU = fs.lstatSync(upper); } catch { stU = null; }
    result = Boolean(stU && stL.dev === stU.dev && stL.ino === stU.ino);
    if (CASE_INSENSITIVE_CACHE.size >= 64) CASE_INSENSITIVE_CACHE.clear();
    CASE_INSENSITIVE_CACHE.set(cacheKey, result);
  } catch {
    result = platform === "darwin";
  } finally {
    if (created) {
      try { fs.unlinkSync(lower); } catch { /* ignore */ }
    }
  }
  return result;
}

export function splitManifestKey(key, validAgents = REMOTE_AGENT_SET) {
  const sep = key.indexOf(":");
  if (sep <= 0) return null;
  const agent = key.slice(0, sep);
  const relPath = key.slice(sep + 1);
  if (!validAgents.has(agent) || !isSafeRelPath(relPath)) return null;
  return { agent, relPath };
}

export function normalizeFileCursor(raw) {
  if (Number.isInteger(raw) && raw >= 0) return { remoteOffset: raw, localSize: raw };
  if (raw && typeof raw === "object") {
    const remoteOffset = Number(raw.remoteOffset);
    const localSize = Number(raw.localSize);
    if (Number.isInteger(remoteOffset) && remoteOffset >= 0 && Number.isInteger(localSize) && localSize >= 0) {
      return { remoteOffset, localSize };
    }
  }
  return null;
}

export function winSafeRelParts(relPath, platform = process.platform) {
  const parts = String(relPath || "").split("/");
  if (platform !== "win32") return parts;
  return parts.map((seg) => sanitizeWinPathSegment(seg));
}

export function defaultLocalRel(relPath, platform = process.platform) {
  return winSafeRelParts(relPath, platform).join("/");
}

export function mirrorKeyNorm(agent, localRel, caseInsensitive = false, unicodeNormalize = false) {
  let full = `${agent}/${localRel}`;
  if (unicodeNormalize) full = full.normalize("NFD");
  if (caseInsensitive) full = full.toLowerCase();
  if (unicodeNormalize && caseInsensitive) full = full.normalize("NFD");
  return full;
}

export function resolveSavedMirrorRel(manifest, key, relPath, platform = process.platform) {
  const saved = manifest.localPaths?.[key];
  if (typeof saved === "string" && isSafeRelPath(saved)) return saved;
  return defaultLocalRel(relPath, platform);
}

export function emptyRejected() {
  return { files: {}, stamps: {}, sqlite: {} };
}

export function normalizeRejectedMap(raw) {
  const out = emptyRejected();
  if (!raw || typeof raw !== "object") return out;
  for (const [bucketName, validAgents, isFile] of [
    ["files", REMOTE_AGENT_SET, true],
    ["stamps", REMOTE_AGENT_SET, false],
    ["sqlite", REMOTE_SQLITE_AGENTS, false],
  ]) {
    const src = raw[bucketName];
    if (!src || typeof src !== "object") continue;
    for (const [k, rawRec] of Object.entries(src)) {
      if (!splitManifestKey(k, validAgents)) continue;
      if (!rawRec || typeof rawRec !== "object") continue;
      let val = null;
      if (isFile) {
        const n = Number(rawRec.value);
        if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) continue;
        val = n;
      } else {
        const s = String(rawRec.value || "").replace(/[\t\r\n]/g, "").trim();
        if (!s) continue;
        val = s;
      }
      const attempts = Math.max(1, Math.round(Number(rawRec.attempts) || 1));
      const nextRetryRaw = Number(rawRec.nextRetryAt);
      const nextRetryAt = Number.isFinite(nextRetryRaw) && nextRetryRaw >= 0 ? nextRetryRaw : 0;
      const err = typeof rawRec.error === "string" && rawRec.error.trim()
        ? rawRec.error.trim().slice(0, 160)
        : "";
      out[bucketName][k] = {
        value: val,
        attempts,
        nextRetryAt,
        ...(err ? { error: err } : {}),
      };
    }
  }
  return out;
}

export function hasRejectedEntries(rejected) {
  if (!rejected || typeof rejected !== "object") return false;
  return ["files", "stamps", "sqlite"].some((b) => Object.keys(rejected[b] || {}).length > 0);
}

/** Pick the single oldest due rejected entry across active agents for independent retry. */
export function selectDueRejectedKey(rejected, activeAgents, now, { skipRetry = false } = {}) {
  if (skipRetry || !rejected || typeof rejected !== "object") return null;
  let best = null;
  for (const [bucketName, validAgents] of [
    ["files", REMOTE_AGENT_SET],
    ["stamps", REMOTE_AGENT_SET],
    ["sqlite", REMOTE_SQLITE_AGENTS],
  ]) {
    const bucket = rejected[bucketName];
    if (!bucket || typeof bucket !== "object") continue;
    for (const [key, rec] of Object.entries(bucket)) {
      const parts = splitManifestKey(key, validAgents);
      if (!parts || (activeAgents && !activeAgents.has(parts.agent))) continue;
      if (!rec || Number(rec.nextRetryAt || 0) > now) continue;
      const retryAt = Number(rec.nextRetryAt || 0);
      const rank = `${bucketName}:${key}`;
      if (!best || retryAt < best.retryAt || (retryAt === best.retryAt && rank < best.rank)) {
        best = { bucket: bucketName, key, agent: parts.agent, rec, retryAt, rank };
      }
    }
  }
  return best ? { bucket: best.bucket, key: best.key, agent: best.agent, rec: best.rec } : null;
}

/** Overlay persisted `rejected` skips + current-run `sessionSkip` onto the wire manifest, unmasking at most `dueRetry`. */
export function buildWireManifestWithRejected(manifest, sessionSkip, dueRetry = null) {
  const wireManifest = {
    files: { ...(manifest?.files || {}) },
    stamps: { ...(manifest?.stamps || {}) },
    sqlite: { ...(manifest?.sqlite || {}) },
  };
  const skippedFiles = new Map();
  for (const bucketName of ["files", "stamps", "sqlite"]) {
    const pers = manifest?.rejected?.[bucketName];
    if (pers && typeof pers === "object") {
      for (const [k, rec] of Object.entries(pers)) {
        if (dueRetry && dueRetry.bucket === bucketName && dueRetry.key === k) continue;
        wireManifest[bucketName][k] = rec.value;
        if (bucketName === "files") skippedFiles.set(k, rec.value);
      }
    }
    const sess = sessionSkip?.[bucketName];
    if (sess && typeof sess === "object") {
      for (const [k, val] of Object.entries(sess)) {
        wireManifest[bucketName][k] = val;
        if (bucketName === "files") skippedFiles.set(k, val);
      }
    }
  }
  return { wireManifest, skippedFiles };
}

export function recordRejectedUpdates(manifest, sessionSkip, appliedRejected, now) {
  let newlyRejected = 0;
  let dirty = false;
  manifest.rejected ||= emptyRejected();
  for (const bucketName of ["files", "stamps", "sqlite"]) {
    for (const [k, info] of Object.entries(appliedRejected?.[bucketName] || {})) {
      if (sessionSkip[bucketName][k] !== info.value) {
        sessionSkip[bucketName][k] = info.value;
        newlyRejected += 1;
      }
      const prevRec = manifest.rejected[bucketName][k];
      if (info.keepBackoff && prevRec) {
        manifest.rejected[bucketName][k] = { ...prevRec, value: info.value };
      } else {
        const attempts = (prevRec?.attempts || 0) + 1;
        const step = REJECTED_RETRY_STEPS_MS[Math.min(attempts - 1, REJECTED_RETRY_STEPS_MS.length - 1)];
        manifest.rejected[bucketName][k] = {
          value: info.value,
          attempts,
          nextRetryAt: now + step,
          ...(info.error ? { error: info.error.slice(0, 160) } : {}),
        };
      }
      dirty = true;
    }
  }
  return { newlyRejected, dirty };
}

export function bumpRejectedBackoff(manifest, dueRetry, now) {
  if (!dueRetry || !manifest?.rejected?.[dueRetry.bucket]?.[dueRetry.key]) return false;
  const prevRec = manifest.rejected[dueRetry.bucket][dueRetry.key];
  const attempts = (prevRec.attempts || 0) + 1;
  const step = REJECTED_RETRY_STEPS_MS[Math.min(attempts - 1, REJECTED_RETRY_STEPS_MS.length - 1)];
  manifest.rejected[dueRetry.bucket][dueRetry.key] = { ...prevRec, attempts, nextRetryAt: now + step };
  return true;
}

export function markPendingRejectedAgents(manifest, activeAgentSet, failedAgents, allErrors) {
  for (const [bucketName, validAgents] of [
    ["files", REMOTE_AGENT_SET],
    ["stamps", REMOTE_AGENT_SET],
    ["sqlite", REMOTE_SQLITE_AGENTS],
  ]) {
    for (const [k, rec] of Object.entries(manifest.rejected?.[bucketName] || {})) {
      const parts = splitManifestKey(k, validAgents);
      if (!parts || !activeAgentSet.has(parts.agent)) continue;
      failedAgents.add(parts.agent);
      if (!allErrors.length) {
        allErrors.push(rec?.error || `Deferred retry for previously rejected remote file ${k}`);
      }
    }
  }
}

export function prioritizeDeferredHosts(hosts, stateMap) {
  return hosts
    .map((h, i) => ({ h, i, deferredAt: Number(stateMap?.get?.(h.id)?.deferredAt) || 0 }))
    .sort((a, b) => {
      const ad = a.deferredAt > 0 ? 0 : 1;
      const bd = b.deferredAt > 0 ? 0 : 1;
      if (ad !== bd) return ad - bd;
      if (a.deferredAt !== b.deferredAt) return a.deferredAt - b.deferredAt;
      return a.i - b.i;
    })
    .map((x) => x.h);
}

export function resolveRemoteHostSyncOutcome({
  entry, agents, onlyAgent, prevState, sourceChanged, manifest, failedAgents, hasUnattributedError, allErrors, now,
}) {
  const enabledAgents = Array.isArray(entry?.agents) ? entry.agents : agents;
  const activeSet = new Set(agents);
  const basePrev = sourceChanged ? null : prevState;
  const runFailed = new Set(failedAgents);
  const runErrors = [...allErrors];
  markPendingRejectedAgents(manifest, activeSet, runFailed, runErrors);
  if (hasUnattributedError) for (const ag of agents) runFailed.add(ag);
  const outsideSet = new Set(enabledAgents.filter((ag) => !activeSet.has(ag)));
  const carryFailed = new Set((Array.isArray(basePrev?.failedAgents) ? basePrev.failedAgents : []).filter((ag) => outsideSet.has(ag)));
  const carryErrors = [];
  if (outsideSet.size) markPendingRejectedAgents(manifest, outsideSet, carryFailed, carryErrors);
  const allFailed = new Set([...runFailed, ...carryFailed]);
  const failedList = enabledAgents.filter((ag) => allFailed.has(ag));
  const runFailedList = agents.filter((ag) => runFailed.has(ag));
  const runSucceeded = agents.filter((ag) => !runFailed.has(ag));
  const nextAgentSyncAt = { ...(basePrev?.agentSyncAt || {}) };
  for (const ag of runSucceeded) nextAgentSyncAt[ag] = now;
  for (const ag of failedList) delete nextAgentSyncAt[ag];
  return {
    offline: runFailedList.length > 0 && runSucceeded.length === 0,
    failedList,
    nextAgentSyncAt,
    lastError: runErrors[0] || (carryFailed.size ? (carryErrors[0] || basePrev?.lastError || `Pending remote sync failure for ${[...carryFailed].join(", ")}`) : ""),
    nextFullSyncAt: !onlyAgent && failedList.length === 0 ? now : (basePrev?.lastFullSyncAt || 0),
  };
}

function sliceSafeUtf16(str, maxLen) {
  if (maxLen <= 0) return "";
  if (str.length <= maxLen) return str;
  const code = str.charCodeAt(maxLen - 1);
  return code >= 0xd800 && code <= 0xdbff ? str.slice(0, maxLen - 1) : str.slice(0, maxLen);
}

function disambiguateSegment(seg, seed, isFilename, attempt, maxSegLen = Infinity) {
  const hash = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 8);
  const tag = attempt > 0 ? `__${hash}_${attempt}` : `__${hash}`;
  if (maxSegLen < tag.length) return "";
  if (isFilename) {
    const m = /^(.*?)(\.jsonl(?:\.zstd|\.zst)?|\.[^./]+)$/i.exec(seg);
    if (m) {
      const stem = m[1] || "file";
      const ext = m[2];
      if (stem.length + tag.length + ext.length <= maxSegLen) return `${stem}${tag}${ext}`;
      return tag.length + ext.length <= maxSegLen ? `${sliceSafeUtf16(stem, maxSegLen - tag.length - ext.length)}${tag}${ext}` : "";
    }
  }
  return seg.length + tag.length <= maxSegLen ? `${seg}${tag}` : `${sliceSafeUtf16(seg, maxSegLen - tag.length)}${tag}`;
}

function registerUsedTarget(usedTargets, agent, localRel, key, relPath, caseInsensitive, unicodeNormalize = false) {
  const parts = String(localRel || "").split("/");
  const rawParts = String(relPath || "").split("/");
  usedTargets.files.set(mirrorKeyNorm(agent, localRel, caseInsensitive, unicodeNormalize), { key, relPath });
  for (let i = 0; i < parts.length - 1; i += 1) {
    const dirNorm = mirrorKeyNorm(agent, parts.slice(0, i + 1).join("/"), caseInsensitive, unicodeNormalize);
    const rawPrefix = rawParts.slice(0, i + 1).join("/");
    let entry = usedTargets.dirs.get(dirNorm);
    if (!entry) {
      entry = { keys: new Set(), rawPrefix, first: { key, relPath } };
      usedTargets.dirs.set(dirNorm, entry);
    }
    entry.keys.add(key);
  }
}

function findTargetConflict(usedTargets, agent, localParts, rawParts, key, caseInsensitive, unicodeNormalize = false) {
  for (let i = 0; i < localParts.length - 1; i += 1) {
    const dirNorm = mirrorKeyNorm(agent, localParts.slice(0, i + 1).join("/"), caseInsensitive, unicodeNormalize);
    const owner = usedTargets.files.get(dirNorm);
    if (owner && owner.key !== key) return { owner, conflictIdx: i };
    const dirOwner = usedTargets.dirs.get(dirNorm);
    const rawPrefix = rawParts.slice(0, i + 1).join("/");
    if (dirOwner && dirOwner.rawPrefix !== rawPrefix && (dirOwner.keys.size > 1 || !dirOwner.keys.has(key))) {
      return { owner: dirOwner.first, conflictIdx: i };
    }
  }
  const fullNorm = mirrorKeyNorm(agent, localParts.join("/"), caseInsensitive, unicodeNormalize);
  const fileOwner = usedTargets.files.get(fullNorm);
  if (fileOwner && fileOwner.key !== key) return { owner: fileOwner, conflictIdx: localParts.length - 1 };
  const dirOwner = usedTargets.dirs.get(fullNorm);
  if (dirOwner && (dirOwner.keys.size > 1 || !dirOwner.keys.has(key))) {
    return { owner: dirOwner.first, conflictIdx: localParts.length - 1 };
  }
  return null;
}

export function buildUsedTargetMap(
  manifest,
  platform = process.platform,
  caseInsensitive = platform === "win32",
  unicodeNormalize = platform === "darwin",
) {
  const usedTargets = { files: new Map(), dirs: new Map() };
  const buckets = [
    [manifest.files, REMOTE_AGENT_SET],
    [manifest.stamps, REMOTE_AGENT_SET],
    [manifest.sqlite, REMOTE_SQLITE_AGENTS],
  ];
  for (const [bucket, validAgents] of buckets) {
    for (const key of Object.keys(bucket || {})) {
      const parts = splitManifestKey(key, validAgents);
      if (!parts) continue;
      const localRel = resolveSavedMirrorRel(manifest, key, parts.relPath, platform);
      registerUsedTarget(usedTargets, parts.agent, localRel, key, parts.relPath, caseInsensitive, unicodeNormalize);
    }
  }
  return usedTargets;
}

export function resolveMirrorRelPath(
  manifest,
  usedTargets,
  agent,
  relPath,
  platform = process.platform,
  caseInsensitive = platform === "win32",
  unicodeNormalize = platform === "darwin",
) {
  const key = `${agent}:${relPath}`;
  const rawParts = relPath.split("/");
  const saved = manifest.localPaths?.[key];
  if (typeof saved === "string" && isSafeRelPath(saved)) {
    const savedParts = saved.split("/");
    if (!findTargetConflict(usedTargets, agent, savedParts, rawParts, key, caseInsensitive, unicodeNormalize)) {
      registerUsedTarget(usedTargets, agent, saved, key, relPath, caseInsensitive, unicodeNormalize);
      return saved;
    }
  }

  const baseParts = winSafeRelParts(relPath, platform);
  const curParts = [...baseParts];
  let conflict = findTargetConflict(usedTargets, agent, curParts, rawParts, key, caseInsensitive, unicodeNormalize);
  if (!conflict) {
    const candidate = curParts.join("/");
    if (candidate !== relPath) manifest.localPaths[key] = candidate;
    else delete manifest.localPaths[key];
    registerUsedTarget(usedTargets, agent, candidate, key, relPath, caseInsensitive, unicodeNormalize);
    return candidate;
  }

  for (let pass = 0; pass < curParts.length && conflict; pass += 1) {
    const ownerParts = String(conflict.owner?.relPath || "").split("/");
    let diffIdx = conflict.conflictIdx;
    const searchLimit = Math.min(rawParts.length, ownerParts.length, conflict.conflictIdx + 1);
    for (let i = 0; i < searchLimit; i += 1) {
      if (rawParts[i] !== ownerParts[i]) {
        diffIdx = i;
        break;
      }
    }
    const isFilename = diffIdx === curParts.length - 1;
    const seed = isFilename ? key : `${agent}:${rawParts.slice(0, diffIdx + 1).join("/")}`;
    const origSeg = curParts[diffIdx];
    const otherLen = curParts.reduce((sum, p, i) => sum + (i === diffIdx ? 0 : p.length), 0) + (curParts.length - 1);
    const maxSegLen = MAX_SAFE_REL_LEN - otherLen;
    let resolvedSeg = "";
    for (let attempt = 0; attempt < 16; attempt++) {
      const nextParts = [...curParts];
      nextParts[diffIdx] = disambiguateSegment(origSeg, seed, isFilename, attempt, maxSegLen);
      const nextRel = nextParts.join("/");
      if (!isSafeRelPath(nextRel)) continue;
      const nextConflict = findTargetConflict(usedTargets, agent, nextParts, rawParts, key, caseInsensitive, unicodeNormalize);
      if (!nextConflict || nextConflict.conflictIdx > diffIdx) {
        resolvedSeg = nextParts[diffIdx];
        conflict = nextConflict;
        break;
      }
    }
    if (!resolvedSeg) return "";
    curParts[diffIdx] = resolvedSeg;
  }
  if (conflict) return "";

  const nextRel = curParts.join("/");
  manifest.localPaths[key] = nextRel;
  registerUsedTarget(usedTargets, agent, nextRel, key, relPath, caseInsensitive, unicodeNormalize);
  return nextRel;
}

export function readSyncManifest(manifestFile, hostDir = "", { platform = process.platform, expectedSource = "", caseInsensitive, unicodeNormalize } = {}) {
  let manifest = { source: expectedSource, files: {}, stamps: {}, sqlite: {}, localPaths: {}, rejected: emptyRejected() };
  let raw = null;
  try {
    raw = fs.readFileSync(manifestFile, "utf8");
  } catch (err) {
    if (err?.code === "EISDIR") return { manifest, sourceChanged: Boolean(expectedSource), verifyError: "" };
    if (err?.code !== "ENOENT") return { manifest, sourceChanged: false, verifyError: `Cannot verify remote sync manifest (${err?.code || "ERR"})` };
    if (!expectedSource || !hostDir) return { manifest, sourceChanged: false, verifyError: "" };
    const { state, code } = inspectDirPresence(hostDir);
    if (state === "unreadable") return { manifest, sourceChanged: false, verifyError: `Cannot verify remote mirror cache directory (${code})` };
    return { manifest, sourceChanged: state === "non-empty", verifyError: "" };
  }
  try {
    const parsed = JSON.parse(raw);
    const savedSource = typeof parsed?.source === "string" ? parsed.source : "";
    if (expectedSource && savedSource !== expectedSource) {
      return { manifest, sourceChanged: true };
    }
    if (typeof parsed?.version === "number" && parsed.version > REMOTE_MANIFEST_VERSION) {
      return {
        manifest: {
          source: expectedSource || savedSource,
          files: {},
          stamps: {},
          sqlite: {},
          localPaths: {},
          rejected: emptyRejected(),
        },
        sourceChanged: false,
        verifyError: "",
      };
    }
    const rawSqlite = parsed?.sqlite && typeof parsed.sqlite === "object" ? { ...parsed.sqlite } : {};
    if (typeof rawSqlite.opencode === "string") {
      rawSqlite["opencode:opencode.db"] = rawSqlite.opencode;
      delete rawSqlite.opencode;
    }
    const rawLocalPaths = parsed?.localPaths && typeof parsed.localPaths === "object" ? parsed.localPaths : {};
    const localPaths = {};
    for (const [k, v] of Object.entries(rawLocalPaths)) {
      if (typeof v === "string" && isSafeRelPath(v)) localPaths[k] = v;
    }
    manifest = {
      source: expectedSource || savedSource,
      files: parsed?.files && typeof parsed.files === "object" ? { ...parsed.files } : {},
      stamps: parsed?.stamps && typeof parsed.stamps === "object" ? { ...parsed.stamps } : {},
      sqlite: rawSqlite,
      localPaths,
      rejected: normalizeRejectedMap(parsed?.rejected),
    };
  } catch {
    return { manifest, sourceChanged: Boolean(expectedSource), verifyError: "" };
  }
  if (!hostDir) return { manifest, sourceChanged: false, verifyError: "" };

  const fold = typeof caseInsensitive === "boolean" ? caseInsensitive : isCaseInsensitiveDir(hostDir, platform);
  const normUnicode = typeof unicodeNormalize === "boolean" ? unicodeNormalize : platform === "darwin";
  const seenFiles = new Map();
  const seenDirs = new Map();
  const aliasedFiles = new Set();
  const aliasedDirs = new Set();
  const recordTarget = (bucket, key, agent, localRel, relPath) => {
    const norm = mirrorKeyNorm(agent, localRel, fold, normUnicode);
    const parts = localRel.split("/");
    const rawParts = String(relPath || "").split("/");
    const dirNorms = [];
    for (let i = 0; i < parts.length - 1; i += 1) {
      dirNorms.push([
        mirrorKeyNorm(agent, parts.slice(0, i + 1).join("/"), fold, normUnicode),
        rawParts.slice(0, i + 1).join("/"),
      ]);
    }

    let conflicted = aliasedFiles.has(norm) || aliasedDirs.has(norm);
    const prevFile = seenFiles.get(norm);
    if (prevFile) {
      aliasedFiles.add(norm);
      delete prevFile.bucket[prevFile.key];
      seenFiles.delete(norm);
      conflicted = true;
    }
    const prevDirs = seenDirs.get(norm);
    if (prevDirs) {
      aliasedDirs.add(norm);
      aliasedFiles.add(norm);
      for (const prev of prevDirs.entries) delete prev.bucket[prev.key];
      seenDirs.delete(norm);
      conflicted = true;
    }
    for (const [dirNorm, rawPrefix] of dirNorms) {
      if (aliasedFiles.has(dirNorm) || aliasedDirs.has(dirNorm)) {
        conflicted = true;
      }
      const blocker = seenFiles.get(dirNorm);
      if (blocker) {
        aliasedFiles.add(dirNorm);
        aliasedDirs.add(dirNorm);
        delete blocker.bucket[blocker.key];
        seenFiles.delete(dirNorm);
        conflicted = true;
      }
      const existingDir = seenDirs.get(dirNorm);
      if (existingDir && existingDir.rawPrefix !== rawPrefix) {
        aliasedDirs.add(dirNorm);
        for (const prev of existingDir.entries) delete prev.bucket[prev.key];
        seenDirs.delete(dirNorm);
        conflicted = true;
      }
    }
    if (conflicted) {
      delete bucket[key];
      return;
    }

    seenFiles.set(norm, { bucket, key });
    for (const [dirNorm, rawPrefix] of dirNorms) {
      let rec = seenDirs.get(dirNorm);
      if (!rec) {
        rec = { rawPrefix, entries: [] };
        seenDirs.set(dirNorm, rec);
      }
      rec.entries.push({ bucket, key });
    }
  };

  for (const [key, rawCursor] of Object.entries(manifest.files)) {
    const parts = splitManifestKey(key);
    const cursor = normalizeFileCursor(rawCursor);
    if (!parts || !cursor) { delete manifest.files[key]; continue; }
    const localRel = resolveSavedMirrorRel(manifest, key, parts.relPath, platform);
    const target = path.join(hostDir, parts.agent, ...localRel.split("/"));
    if (!isPathInsideDir(target, hostDir)) { delete manifest.files[key]; continue; }
    try {
      const st = fs.statSync(target);
      if (!st.isFile() || st.size !== cursor.localSize) { delete manifest.files[key]; continue; }
    } catch {
      delete manifest.files[key];
      continue;
    }
    recordTarget(manifest.files, key, parts.agent, localRel, parts.relPath);
  }
  for (const bucketName of ["stamps", "sqlite"]) {
    const valid = bucketName === "sqlite" ? REMOTE_SQLITE_AGENTS : REMOTE_AGENT_SET;
    const bucket = manifest[bucketName];
    for (const key of Object.keys(bucket)) {
      const parts = splitManifestKey(key, valid);
      if (!parts) { delete bucket[key]; continue; }
      const localRel = resolveSavedMirrorRel(manifest, key, parts.relPath, platform);
      const target = path.join(hostDir, parts.agent, ...localRel.split("/"));
      let isFile = false;
      try { isFile = isPathInsideDir(target, hostDir) && fs.statSync(target).isFile(); } catch { isFile = false; }
      if (!isFile) { delete bucket[key]; continue; }
      recordTarget(bucket, key, parts.agent, localRel, parts.relPath);
    }
  }
  for (const key of Object.keys(manifest.localPaths)) {
    if (!(key in manifest.files) && !(key in manifest.stamps) && !(key in manifest.sqlite)) {
      delete manifest.localPaths[key];
    }
  }
  for (const [key, rec] of Object.entries(manifest.rejected.files)) {
    if (normalizeFileCursor(manifest.files[key])?.remoteOffset === rec.value) {
      delete manifest.rejected.files[key];
    }
  }
  for (const bucketName of ["stamps", "sqlite"]) {
    for (const [key, rec] of Object.entries(manifest.rejected[bucketName])) {
      if (manifest[bucketName][key] === rec.value) {
        delete manifest.rejected[bucketName][key];
      }
    }
  }
  return { manifest, sourceChanged: false, verifyError: "" };
}

export function serializeManifestInput(manifest) {
  const lines = [];
  for (const [key, rawCursor] of Object.entries(manifest.files || {})) {
    const parts = splitManifestKey(key);
    const cursor = normalizeFileCursor(rawCursor);
    if (!parts || !cursor) continue;
    lines.push(`J\t${parts.agent}\t${parts.relPath}\t${cursor.remoteOffset}`);
  }
  for (const [key, stamp] of Object.entries(manifest.stamps || {})) {
    const parts = splitManifestKey(key);
    if (!parts || !stamp) continue;
    lines.push(`W\t${parts.agent}\t${parts.relPath}\t${String(stamp).replace(/[\t\r\n]/g, "")}`);
  }
  for (const [key, stamp] of Object.entries(manifest.sqlite || {})) {
    const parts = splitManifestKey(key, REMOTE_SQLITE_AGENTS);
    if (!parts || !stamp) continue;
    lines.push(`S\t${parts.agent}\t${parts.relPath}\t${String(stamp).replace(/[\t\r\n]/g, "")}`);
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

export function serializeManifestForDisk(manifest) {
  const out = {
    version: REMOTE_MANIFEST_VERSION,
    ...(manifest.source ? { source: manifest.source } : {}),
    files: manifest.files || {},
    stamps: manifest.stamps || {},
    sqlite: manifest.sqlite || {},
  };
  if (manifest.localPaths && Object.keys(manifest.localPaths).length) {
    out.localPaths = manifest.localPaths;
  }
  if (hasRejectedEntries(manifest.rejected)) {
    out.rejected = manifest.rejected;
  }
  return JSON.stringify(out);
}
