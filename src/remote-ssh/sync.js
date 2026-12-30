// Read-only SSH incremental log sync for remote CLI agents.
// Reuses user's ~/.ssh/config & ssh-agent without storing credentials or deploying remote daemons.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { cleanEnv, findInPathDirs } from "../delegation/cli-env.js";
import { appendFileWithRetrySync, isPathInsideDir, readEnvPath, splitEnvPath, writeAtomicSync } from "../infra/platform.js";
import { killChildProcess } from "../security.js";
import {
  REMOTE_SQLITE_AGENTS,
  isSafeRelPath,
  listRemoteHosts,
  normalizeRemoteHostEntry,
  remoteHostSourceSignature,
  validateSshHost,
} from "./config.js";
import {
  purgeRemoteHostCache,
  remoteHostCacheDir,
} from "./cache-paths.js";
import {
  buildUsedTargetMap,
  buildWireManifestWithRejected,
  bumpRejectedBackoff,
  emptyRejected,
  isCaseInsensitiveDir,
  normalizeFileCursor,
  prioritizeDeferredHosts,
  readSyncManifest,
  recordRejectedUpdates,
  resolveMirrorRelPath,
  resolveRemoteHostSyncOutcome,
  selectDueRejectedKey,
  serializeManifestForDisk,
  serializeManifestInput,
} from "./manifest.js";
import {
  DEFAULT_BATCH_BUDGET_BYTES,
  MAX_STDOUT_BYTES,
  buildRemoteSyncScript,
  extractErrorAgent,
  packRemoteShellStdin,
  parseRemoteSyncStream,
  shSingleQuote,
} from "./wire.js";

export {
  REMOTE_AGENT_SPECS,
  REMOTE_MANIFEST_VERSION,
  REMOTE_SSH_PROTOCOL_VERSION,
  REMOTE_TRACKING_AGENTS,
  listRemoteHosts,
  migrateLegacyRemoteHostIds,
  normalizeRemoteHostEntry,
  normalizeRemoteHostId,
  parseSshConfigHosts,
  remoteCacheRoot,
  remoteHostSourceSignature,
  suggestRemoteHostId,
  validateSshHost,
} from "./config.js";
export {
  ensureRemoteHostCachePurged,
  isRemoteCacheSourceMatched,
  purgeRemoteHostCache,
  remoteCodexDirs,
  remoteGeminiDirs,
  remoteHostCacheDir,
  remoteHostDatabases,
  remoteHostRoots,
  remoteKimiCodeDirGroups,
  resolveRemoteHostForPath,
} from "./cache-paths.js";
export {
  collectHostChoices,
  formatHostProjectLabel,
  matchesHostFilter,
  remoteAgentLabel,
  remoteHostLabel,
} from "./host-labels.js";
export { isCaseInsensitiveDir, winSafeRelParts } from "./manifest.js";
export { buildRemoteSyncScript, packRemoteShellStdin, parseRemoteSyncStream } from "./wire.js";

const DEFAULT_MAX_BATCHES = 8;
const DEFAULT_SYNC_BUDGET_MS = 55_000;
const MAX_SQLITE_UNZIP_BYTES = 128 * 1024 * 1024;
const BACKOFF_STEPS_MS = [30_000, 60_000, 120_000, 300_000];

/** Locate the `ssh` binary across PATH and standard Windows OpenSSH / Git for Windows locations. */
export function resolveSshBinary({
  platform = process.platform,
  env = process.env,
  isFile = (p) => {
    try { return fs.statSync(p).isFile(); } catch { return false; }
  },
} = {}) {
  const dirs = splitEnvPath(readEnvPath(env, platform), platform);
  if (platform !== "win32") dirs.push("/usr/bin", "/usr/local/bin", "/opt/homebrew/bin");
  for (const dir of dirs) {
    if (isFile(path.join(dir, platform === "win32" ? "ssh.exe" : "ssh"))) {
      return path.join(dir, platform === "win32" ? "ssh.exe" : "ssh");
    }
  }
  const fromPath = findInPathDirs("ssh", dirs, { platform, env });
  if (fromPath) return fromPath;
  if (platform === "win32") {
    const candidates = [
      path.join(env?.SystemRoot || "C:\\Windows", "System32", "OpenSSH", "ssh.exe"),
      path.join(env?.ProgramFiles || "C:\\Program Files", "Git", "usr", "bin", "ssh.exe"),
      path.join(env?.["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Git", "usr", "bin", "ssh.exe"),
    ];
    for (const cand of candidates) {
      if (isFile(cand)) return cand;
    }
    return "ssh.exe";
  }
  return "ssh";
}


function isSafeSocketDir(dir, uid) {
  try {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    if (typeof uid === "number" && st.uid !== uid) return false;
    if ((st.mode & 0o077) !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

/** Build safe argv for `ssh` without shell interpolation or option injection. */
export function buildSshArgs(entry, remoteCommand, {
  platform = process.platform,
  tmpDir = os.tmpdir(),
  fallbackRoot = "/tmp",
  timeoutSec = 8,
} = {}) {
  const host = validateSshHost(entry?.host);
  if (!host) throw new Error("Invalid SSH host");
  const args = [
    "-o", "BatchMode=yes",
    "-o", `ConnectTimeout=${Math.max(2, Math.min(30, Math.round(Number(timeoutSec) || 8)))}`,
    "-o", "ServerAliveInterval=5",
    "-o", "ServerAliveCountMax=2",
  ];
  if (platform !== "win32") {
    const tag = crypto
      .createHash("sha256")
      .update(`${String(entry?.id || "")}\0${host}`)
      .digest("hex")
      .slice(0, 8);
    const sockName = `ad-${tag}-%C`;
    // Keep expanded ControlPath (%C = 40 hex chars, +38 over "%C") <= 84 bytes
    // so OpenSSH's +17-byte temp suffix fits macOS's 104-byte sun_path limit.
    let ctrlPath = path.join(tmpDir, sockName);
    let canMultiplex = true;
    if (Buffer.byteLength(ctrlPath, "utf8") + 38 > 84) {
      const uid = typeof process.getuid === "function" ? process.getuid() : 0;
      const shortDir = path.join(fallbackRoot, `ad-${uid}`);
      try { fs.mkdirSync(shortDir, { recursive: false, mode: 0o700 }); } catch { /* exists or denied */ }
      const shortCtrl = path.join(shortDir, sockName);
      if (isSafeSocketDir(shortDir, uid) && Buffer.byteLength(shortCtrl, "utf8") + 38 <= 84) {
        ctrlPath = shortCtrl;
      } else {
        canMultiplex = false;
      }
    }
    if (canMultiplex) {
      args.push(
        "-o", "ControlMaster=auto",
        "-o", "ControlPersist=120",
        "-o", `ControlPath=${ctrlPath}`,
      );
    }
  }
  args.push("--", host, remoteCommand);
  return args;
}

/** Execute `ssh` in non-interactive BatchMode with timeout, `cleanEnv()`, and output caps. */
export function defaultSshTransport({
  args,
  stdin = "",
  timeoutMs = 20_000,
  maxBuffer = MAX_STDOUT_BYTES,
  bin = "",
  env = null,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let overflowErr = null;
    let timer = null;
    let forceKillTimer = null;
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;

    let child;
    try {
      child = spawn(bin || resolveSshBinary(), args, { windowsHide: true, env: env || cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      resolve({ ok: false, code: null, stdout: Buffer.alloc(0), stderr: String(err?.message || err), error: err, timedOut: false });
      return;
    }
    child.stdin?.on?.("error", () => {});

    const finish = (code, err = null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      const stdout = Buffer.concat(outChunks);
      const stderr = Buffer.concat(errChunks).toString("utf8");
      const error = err || overflowErr || (timedOut ? Object.assign(new Error("SSH timed out"), { code: "ETIMEDOUT" }) : null);
      resolve({
        ok: !error && code === 0,
        code: typeof code === "number" ? code : null,
        stdout,
        stderr,
        error,
        timedOut,
      });
    };

    const escalate = () => {
      killChildProcess(child);
      if (forceKillTimer) return;
      forceKillTimer = setTimeout(() => {
        if (settled) return;
        try { if (process.platform !== "win32") child.kill("SIGKILL"); } catch { /* gone */ }
        finish(null);
      }, 400);
      if (typeof forceKillTimer.unref === "function") forceKillTimer.unref();
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        escalate();
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }

    const push = (chunks, total, chunk, isOut) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (total + buf.length > maxBuffer) {
        if (!overflowErr) {
          overflowErr = new Error(`SSH output exceeded ${maxBuffer} bytes`);
          escalate();
        }
        return total;
      }
      chunks.push(buf);
      if (isOut) outBytes += buf.length;
      else errBytes += buf.length;
      return total + buf.length;
    };

    child.stdout?.on("data", (d) => push(outChunks, outBytes, d, true));
    child.stderr?.on("data", (d) => push(errChunks, errBytes, d, false));
    child.on("error", (err) => finish(null, err));
    child.on("close", (code) => finish(code, null));
    try {
      if (stdin) child.stdin?.write(stdin);
      child.stdin?.end();
    } catch { /* ignore broken pipe */ }
  });
}

function applyParsedSyncFrames(hostDir, manifest, parsed, {
  platform = process.platform,
  caseInsensitive = platform === "win32",
  unicodeNormalize = platform === "darwin",
  maxSqliteUnzipBytes = MAX_SQLITE_UNZIP_BYTES,
  skippedFiles = null,
} = {}) {
  manifest.localPaths ||= {};
  manifest.rejected ||= emptyRejected();
  const usedTargets = buildUsedTargetMap(manifest, platform, caseInsensitive, unicodeNormalize);
  const frameErrors = [];
  const failedAgents = new Set();
  const rejected = { files: {}, stamps: {}, sqlite: {} };
  const succeeded = { files: [], stamps: [], sqlite: [] };
  let updatedFiles = 0;
  let updatedDbs = 0;
  let clearedRejected = 0;

  for (const f of parsed.files) {
    const key = `${f.agent}:${f.relPath}`;
    try {
      const localRel = resolveMirrorRelPath(manifest, usedTargets, f.agent, f.relPath, platform, caseInsensitive, unicodeNormalize);
      if (!localRel) {
        const msg = `Mirror path collision for ${key}`;
        failedAgents.add(f.agent);
        rejected.files[key] = { value: f.offset + f.data.length, error: msg };
        frameErrors.push(msg);
        continue;
      }
      const target = path.join(hostDir, f.agent, ...localRel.split("/"));
      if (!isPathInsideDir(target, hostDir)) continue;
      let curSize = 0;
      try {
        curSize = fs.statSync(target).size;
      } catch { /* new file */ }
      const prevCursor = normalizeFileCursor(manifest.files[key]);
      const expectedRemoteOffset = prevCursor && prevCursor.localSize === curSize ? prevCursor.remoteOffset : curSize;
      const skippedOff = skippedFiles?.get?.(key);
      if (f.offset > 0 && skippedOff !== undefined && f.offset === skippedOff && f.offset !== expectedRemoteOffset) {
        const msg = `Deferred gapped append for ${key} until rejected segment retries`;
        failedAgents.add(f.agent);
        rejected.files[key] = { value: f.offset + f.data.length, error: msg, keepBackoff: true };
        frameErrors.push(msg);
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const canAppend = f.offset > 0 && curSize > 0 && f.offset === expectedRemoteOffset;
      if (!canAppend) {
        writeAtomicSync(target, f.data);
      } else if (f.data.length > 0) {
        appendFileWithRetrySync(target, f.data);
      }
      const nextRemoteOffset = f.offset + f.data.length;
      let nextLocalSize = canAppend ? curSize + f.data.length : f.data.length;
      try {
        nextLocalSize = fs.statSync(target).size;
      } catch { /* fallback */ }
      manifest.files[key] = nextRemoteOffset === nextLocalSize
        ? nextRemoteOffset
        : { remoteOffset: nextRemoteOffset, localSize: nextLocalSize };
      if (manifest.rejected.files?.[key]) {
        delete manifest.rejected.files[key];
        clearedRejected += 1;
      }
      succeeded.files.push(key);
      updatedFiles += 1;
    } catch {
      const msg = `Failed to write mirror file for ${f.agent}:${f.relPath}`;
      failedAgents.add(f.agent);
      rejected.files[key] = { value: f.offset + f.data.length, error: msg };
      frameErrors.push(msg);
    }
  }

  for (const w of parsed.wholes || []) {
    const key = `${w.agent}:${w.relPath}`;
    try {
      const localRel = resolveMirrorRelPath(manifest, usedTargets, w.agent, w.relPath, platform, caseInsensitive, unicodeNormalize);
      if (!localRel) {
        const msg = `Mirror path collision for ${key}`;
        failedAgents.add(w.agent);
        if (w.stamp) rejected.stamps[key] = { value: w.stamp, error: msg };
        frameErrors.push(msg);
        continue;
      }
      const target = path.join(hostDir, w.agent, ...localRel.split("/"));
      if (!isPathInsideDir(target, hostDir)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeAtomicSync(target, w.data);
      if (w.stamp) manifest.stamps[key] = w.stamp;
      if (manifest.rejected.stamps?.[key]) {
        delete manifest.rejected.stamps[key];
        clearedRejected += 1;
      }
      succeeded.stamps.push(key);
      updatedFiles += 1;
    } catch {
      const msg = `Failed to write mirror metadata for ${w.agent}:${w.relPath}`;
      failedAgents.add(w.agent);
      if (w.stamp) rejected.stamps[key] = { value: w.stamp, error: msg };
      frameErrors.push(msg);
    }
  }

  for (const b of parsed.binaries) {
    if (!REMOTE_SQLITE_AGENTS.has(b.agent) || !isSafeRelPath(b.relPath)) continue;
    const key = `${b.agent}:${b.relPath}`;
    let unpacked = false;
    try {
      const localRel = resolveMirrorRelPath(manifest, usedTargets, b.agent, b.relPath, platform, caseInsensitive, unicodeNormalize);
      if (!localRel) {
        const msg = `Mirror path collision for ${key}`;
        failedAgents.add(b.agent);
        if (b.stamp) rejected.sqlite[key] = { value: b.stamp, error: msg };
        frameErrors.push(msg);
        continue;
      }
      const target = path.join(hostDir, b.agent, ...localRel.split("/"));
      if (!isPathInsideDir(target, hostDir)) continue;
      const rawDb = gunzipSync(b.gzipData, { maxOutputLength: maxSqliteUnzipBytes });
      unpacked = true;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeAtomicSync(target, rawDb);
      if (b.stamp) manifest.sqlite[key] = b.stamp;
      if (manifest.rejected.sqlite?.[key]) {
        delete manifest.rejected.sqlite[key];
        clearedRejected += 1;
      }
      succeeded.sqlite.push(key);
      updatedDbs += 1;
    } catch (err) {
      failedAgents.add(b.agent);
      const msg = String(err?.message || err || "SQLite snapshot decompression failed");
      const errText = unpacked
        ? `Failed to write SQLite snapshot for ${b.agent}:${b.relPath}`
        : (err?.code === "ERR_BUFFER_TOO_LARGE" || err instanceof RangeError || /buffer|output length/i.test(msg)
          ? `SQLite snapshot exceeded decompressed size limit (${maxSqliteUnzipBytes} bytes) for ${b.agent}:${b.relPath}`
          : `Failed to unpack SQLite snapshot for ${b.agent}:${b.relPath}`);
      if (b.stamp) rejected.sqlite[key] = { value: b.stamp, error: errText };
      frameErrors.push(errText);
    }
  }
  return { updatedFiles, updatedDbs, clearedRejected, errors: frameErrors, failedAgents: [...failedAgents], rejected, succeeded };
}

function buildOfflineState(entry, prev, now, errMsg, { source = "", updatedFiles, updatedDbs, nextRetryAt, resumePending = false } = {}) {
  const consecutiveErrors = (prev?.consecutiveErrors || 0) + 1;
  const backoff = BACKOFF_STEPS_MS[Math.min(consecutiveErrors - 1, BACKOFF_STEPS_MS.length - 1)];
  return {
    id: entry.id,
    host: entry.host,
    label: entry.label,
    ...(source ? { source } : prev?.source ? { source: prev.source } : {}),
    status: "offline",
    lastSyncAt: prev?.lastSyncAt || 0,
    ...(prev?.lastFullSyncAt ? { lastFullSyncAt: prev.lastFullSyncAt } : {}),
    ...(prev?.agentSyncAt ? { agentSyncAt: { ...prev.agentSyncAt } } : {}),
    lastAttemptAt: now,
    nextRetryAt: nextRetryAt ?? (now + backoff),
    ...(resumePending ? { resumePending: true } : {}),
    consecutiveErrors,
    lastError: errMsg,
    updatedFiles: updatedFiles ?? (prev?.updatedFiles || 0),
    updatedDbs: updatedDbs ?? (prev?.updatedDbs || 0),
  };
}

/** Incrementally sync a single configured SSH host into its local mirror cache. */
export async function syncRemoteHost(rawEntry, rawOpts = {}) {
  const {
    homeDir = "",
    force = false,
    onlyAgent = "",
    sinceDays = 14,
    transport = defaultSshTransport,
    purgeCache = purgeRemoteHostCache,
    writeManifest = writeAtomicSync,
    now = Date.now(),
    stateMap = null,
    timeoutMs = 20_000,
    platform = process.platform,
    caseInsensitive = undefined,
    unicodeNormalize = undefined,
    maxBatchBytes = DEFAULT_BATCH_BUDGET_BYTES,
    maxBatches = DEFAULT_MAX_BATCHES,
    maxDurationMs = DEFAULT_SYNC_BUDGET_MS,
    deadlineAt = 0,
    clock = () => Date.now(),
    onSourceReset = null,
    isSourceCurrent = null,
    maxSqliteUnzipBytes = MAX_SQLITE_UNZIP_BYTES,
  } = rawOpts;
  const hasFixedNow = rawOpts?.now !== undefined && rawOpts?.clock === undefined;
  const startedClock = clock();
  const currentNow = () => (hasFixedNow ? now : now + Math.max(0, clock() - startedClock));
  const entry = normalizeRemoteHostEntry(rawEntry);
  if (!entry || !entry.enabled) return null;

  const agents = onlyAgent
    ? entry.agents.filter((a) => a === onlyAgent)
    : entry.agents;
  const prev = stateMap?.get?.(entry.id) || null;
  if (!agents.length) {
    const skipped = { ...(prev || {}), id: entry.id, host: entry.host, label: entry.label, status: prev?.status || "idle" };
    stateMap?.set?.(entry.id, skipped);
    return skipped;
  }

  const sourceSig = remoteHostSourceSignature(entry);
  const sameSource = Boolean(prev && (!prev.source || prev.source === sourceSig));
  if (!force && prev && sameSource) {
    if (prev.nextRetryAt && now < prev.nextRetryAt) return prev;
    const intervalMs = entry.syncIntervalSec * 1000;
    const isFresh = (prev.status === "ok" || prev.status === "partial") && agents.every((ag) => {
      const ts = prev.agentSyncAt
        ? (prev.agentSyncAt[ag] || 0)
        : (prev.lastFullSyncAt || prev.lastSyncAt || 0);
      return ts > 0 && (now - ts) < intervalMs;
    });
    if (isFresh) {
      if (prev.deferredAt) {
        const cleaned = { ...prev };
        delete cleaned.deferredAt;
        stateMap?.set?.(entry.id, cleaned);
        return cleaned;
      }
      return prev;
    }
  }

  const hostDir = remoteHostCacheDir(entry.id, { homeDir });
  const manifestFile = path.join(hostDir, ".sync-manifest.json");
  const prevState = sameSource ? prev : null;
  const foldCase = typeof caseInsensitive === "boolean" ? caseInsensitive : isCaseInsensitiveDir(hostDir, platform);
  const normUnicode = typeof unicodeNormalize === "boolean" ? unicodeNormalize : platform === "darwin";
  let { manifest, sourceChanged, verifyError } = readSyncManifest(manifestFile, hostDir, {
    platform,
    expectedSource: sourceSig,
    caseInsensitive: foldCase,
    unicodeNormalize: normUnicode,
  });
  if (verifyError) {
    const nextState = buildOfflineState(entry, prevState, now, verifyError, { source: sourceSig });
    stateMap?.set?.(entry.id, nextState);
    return nextState;
  }
  if (sourceChanged) {
    const purged = purgeCache(entry.id, { homeDir });
    onSourceReset?.(entry.id, hostDir);
    if (!purged || fs.existsSync(hostDir)) {
      const nextState = buildOfflineState(
        entry,
        prevState,
        now,
        "Failed to purge stale remote mirror cache before source switch",
        { source: sourceSig },
      );
      stateMap?.set?.(entry.id, nextState);
      return nextState;
    }
  }
  let totalUpdatedFiles = 0;
  let totalUpdatedDbs = 0;
  const commitManifest = (label, failNow = currentNow()) => {
    try {
      writeManifest(manifestFile, serializeManifestForDisk(manifest));
      return null;
    } catch (err) {
      const detail = String(err?.message || err || "").trim();
      const msg = detail ? `${label}: ${detail}` : label;
      const nextState = buildOfflineState(entry, prevState, failNow, msg.slice(0, 240), {
        source: sourceSig,
        updatedFiles: totalUpdatedFiles || (prevState?.updatedFiles || 0),
        updatedDbs: totalUpdatedDbs || (prevState?.updatedDbs || 0),
      });
      stateMap?.set?.(entry.id, nextState);
      return nextState;
    }
  };
  try {
    fs.mkdirSync(hostDir, { recursive: true });
  } catch (err) {
    const detail = String(err?.message || err || "").trim();
    const msg = detail ? `Failed to create remote mirror cache: ${detail}` : "Failed to create remote mirror cache";
    const nextState = buildOfflineState(entry, prevState, now, msg.slice(0, 240), {
      source: sourceSig,
      updatedFiles: prevState?.updatedFiles || 0,
      updatedDbs: prevState?.updatedDbs || 0,
    });
    stateMap?.set?.(entry.id, nextState);
    return nextState;
  }
  if (sourceChanged) {
    manifest = { source: sourceSig, files: {}, stamps: {}, sqlite: {}, localPaths: {}, rejected: emptyRejected() };
    const initErr = commitManifest("Failed to initialize remote sync manifest");
    if (initErr) return initErr;
  }

  const script = buildRemoteSyncScript({
    agents,
    days: sinceDays,
    maxBatchBytes,
    claudeDir: entry.claudeDir,
    codexHome: entry.codexHome,
    opencodeDb: entry.opencodeDb,
    hermesHome: entry.hermesHome,
    geminiHome: entry.geminiHome,
    kimiHome: entry.kimiHome,
  });
  const args = buildSshArgs(entry, "sh -s", { platform });
  const batchLimit = Math.max(1, Math.min(64, Math.round(Number(maxBatches) || DEFAULT_MAX_BATCHES)));
  const effectiveDeadline = deadlineAt > 0 ? deadlineAt : (maxDurationMs > 0 ? clock() + maxDurationMs : 0);

  const allErrors = [];
  const failedAgents = new Set();
  manifest.rejected ||= emptyRejected();
  const activeAgentSet = new Set(agents);
  const dueRetry = selectDueRejectedKey(manifest.rejected, activeAgentSet, now, {
    skipRetry: Boolean(prevState?.resumePending),
  });
  const receivedKeys = new Set();
  const sessionSkip = { files: {}, stamps: {}, sqlite: {} };
  let rejectedDirty = false;
  let hasUnattributedError = false;
  let completed = false;
  let stoppedOnMore = false;
  let deadlinePaused = false;
  let incompleteReason = "";

  for (let batch = 0; batch < batchLimit; batch++) {
    let batchTimeoutMs = timeoutMs;
    if (effectiveDeadline > 0) {
      const remainingMs = effectiveDeadline - clock();
      if (remainingMs < 2_000) {
        if (batch === 0 && totalUpdatedFiles === 0 && totalUpdatedDbs === 0) {
          const deferredAt = prevState?.deferredAt || now;
          const deferred = prevState && prevState.status === "ok"
            ? { ...prevState, deferredAt }
            : {
              ...buildOfflineState(entry, prevState, now, "Deferred SSH sync before scan deadline", { source: sourceSig, nextRetryAt: 0 }),
              deferredAt,
            };
          stateMap?.set?.(entry.id, deferred);
          return deferred;
        }
        stoppedOnMore = true;
        deadlinePaused = true;
        incompleteReason = "";
        break;
      }
      batchTimeoutMs = Math.min(timeoutMs, remainingMs);
    }

    const { wireManifest, skippedFiles } = buildWireManifestWithRejected(manifest, sessionSkip, dueRetry);
    const stdin = packRemoteShellStdin(script, serializeManifestInput(wireManifest));
    let res;
    try {
      res = await transport({ entry, args, stdin, timeoutMs: batchTimeoutMs });
    } catch (err) {
      res = { ok: false, code: null, stdout: Buffer.alloc(0), stderr: String(err?.message || err), error: err };
    }

    if (isSourceCurrent && !isSourceCurrent()) return null;
    const attemptNow = currentNow();
    if (!res?.ok) {
      const errMsg = String(res?.stderr || res?.error?.message || `SSH exited ${res?.code ?? "unknown"}`).trim().slice(0, 240);
      const nextState = buildOfflineState(entry, prevState, attemptNow, errMsg, {
        source: sourceSig,
        updatedFiles: totalUpdatedFiles || (prevState?.updatedFiles || 0),
        updatedDbs: totalUpdatedDbs || (prevState?.updatedDbs || 0),
      });
      stateMap?.set?.(entry.id, nextState);
      return nextState;
    }

    const parsed = parseRemoteSyncStream(res.stdout);
    for (const f of parsed.files) receivedKeys.add(`files:${f.agent}:${f.relPath}`);
    for (const w of parsed.wholes || []) receivedKeys.add(`stamps:${w.agent}:${w.relPath}`);
    for (const b of parsed.binaries) receivedKeys.add(`sqlite:${b.agent}:${b.relPath}`);

    const applied = applyParsedSyncFrames(hostDir, manifest, parsed, {
      platform,
      caseInsensitive: foldCase,
      unicodeNormalize: normUnicode,
      maxSqliteUnzipBytes,
      skippedFiles,
    });
    for (const bucketName of ["files", "stamps", "sqlite"]) {
      for (const k of applied.succeeded?.[bucketName] || []) delete sessionSkip[bucketName][k];
    }
    totalUpdatedFiles += applied.updatedFiles;
    totalUpdatedDbs += applied.updatedDbs;
    allErrors.push(...parsed.errors, ...applied.errors);
    for (const ag of applied.failedAgents) failedAgents.add(ag);
    for (const msg of parsed.errors) {
      const ag = extractErrorAgent(msg);
      if (ag) failedAgents.add(ag);
      else hasUnattributedError = true;
    }
    const { newlyRejected, dirty: rejChanged } = recordRejectedUpdates(manifest, sessionSkip, applied.rejected, attemptNow);
    if (rejChanged) rejectedDirty = true;

    if (parsed.completed && dueRetry && !receivedKeys.has(`${dueRetry.bucket}:${dueRetry.key}`)) {
      if (!failedAgents.has(dueRetry.agent) && !hasUnattributedError) {
        delete manifest.rejected[dueRetry.bucket][dueRetry.key];
        rejectedDirty = true;
      } else if (bumpRejectedBackoff(manifest, dueRetry, attemptNow)) {
        rejectedDirty = true;
      }
    }

    if (applied.updatedFiles > 0 || applied.updatedDbs > 0 || applied.clearedRejected > 0 || rejectedDirty || parsed.completed || sourceChanged) {
      const commitErr = commitManifest("Failed to save remote sync manifest", attemptNow);
      if (commitErr) return commitErr;
      rejectedDirty = false;
    }

    if (parsed.completed) {
      completed = true;
      break;
    }
    if (parsed.hasMore) {
      if (applied.updatedFiles === 0 && applied.updatedDbs === 0 && newlyRejected === 0) {
        incompleteReason = allErrors[0] || "Incomplete SSH sync batch (no progress before MORE)";
        break;
      }
      stoppedOnMore = true;
      continue;
    }
    incompleteReason = allErrors[0] || "Incomplete SSH sync response (missing DONE)";
    break;
  }

  const endNow = currentNow();
  if (!completed) {
    const errText = deadlinePaused
      ? "Paused SSH sync batch before scan deadline (will resume)"
      : (incompleteReason || allErrors[0] || "Incomplete SSH sync batch (more data pending)");
    const canResumeSoon = (stoppedOnMore && !incompleteReason) || deadlinePaused;
    const nextState = buildOfflineState(
      entry,
      prevState,
      endNow,
      errText,
      {
        source: sourceSig,
        updatedFiles: totalUpdatedFiles || (prevState?.updatedFiles || 0),
        updatedDbs: totalUpdatedDbs || (prevState?.updatedDbs || 0),
        ...(canResumeSoon ? { nextRetryAt: 0, resumePending: true } : {}),
      },
    );
    stateMap?.set?.(entry.id, nextState);
    return nextState;
  }

  const outcome = resolveRemoteHostSyncOutcome({
    entry, agents, onlyAgent, prevState, sourceChanged, manifest, failedAgents, hasUnattributedError, allErrors, now,
  });
  if (outcome.offline) {
    const nextState = buildOfflineState(
      entry,
      { ...(prevState || {}), agentSyncAt: outcome.nextAgentSyncAt },
      endNow,
      outcome.lastError || "Remote sync failed",
      { source: sourceSig, updatedFiles: totalUpdatedFiles || (prevState?.updatedFiles || 0), updatedDbs: totalUpdatedDbs || (prevState?.updatedDbs || 0) },
    );
    nextState.failedAgents = outcome.failedList;
    stateMap?.set?.(entry.id, nextState);
    return nextState;
  }
  const isPartial = outcome.failedList.length > 0;
  const nextState = {
    id: entry.id,
    host: entry.host,
    label: entry.label,
    source: sourceSig,
    status: isPartial ? "partial" : "ok",
    ...(isPartial ? { failedAgents: outcome.failedList } : {}),
    lastSyncAt: now,
    lastFullSyncAt: outcome.nextFullSyncAt,
    agentSyncAt: outcome.nextAgentSyncAt,
    lastAttemptAt: now,
    nextRetryAt: 0,
    consecutiveErrors: 0,
    lastError: outcome.lastError,
    updatedFiles: totalUpdatedFiles,
    updatedDbs: totalUpdatedDbs,
  };
  stateMap?.set?.(entry.id, nextState);
  return nextState;
}

/** Sync all enabled remote hosts with bounded concurrency (max 3). */
export async function syncRemoteHosts(settings, opts = {}) {
  const hosts = listRemoteHosts(settings).filter((h) => h.enabled);
  const stateMap = opts.stateMap instanceof Map ? opts.stateMap : new Map();
  if (!hosts.length) return stateMap;

  const clock = typeof opts.clock === "function" ? opts.clock : () => Date.now();
  const maxDurationMs = opts.maxDurationMs ?? DEFAULT_SYNC_BUDGET_MS;
  const deadlineAt = opts.deadlineAt > 0
    ? opts.deadlineAt
    : (maxDurationMs > 0 ? clock() + maxDurationMs : 0);

  const orderedHosts = prioritizeDeferredHosts(hosts, stateMap);

  const limit = Math.max(1, Math.min(4, Number(opts.concurrency) || 3));
  let idx = 0;
  const runNext = async () => {
    while (idx < orderedHosts.length) {
      const entry = orderedHosts[idx++];
      const entrySig = remoteHostSourceSignature(entry);
      const checkCurrent = typeof opts.isSourceCurrent === "function"
        ? () => opts.isSourceCurrent(entry, entrySig)
        : () => {
          const live = listRemoteHosts(settings).find((h) => h.id === entry.id && h.enabled);
          return Boolean(live && remoteHostSourceSignature(live) === entrySig);
        };
      if (!checkCurrent()) continue;
      await syncRemoteHost(entry, { ...opts, stateMap, deadlineAt, clock, isSourceCurrent: checkCurrent });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, orderedHosts.length) }, () => runNext()));
  return stateMap;
}

/** Probe SSH reachability and remote agent log availability for Settings UI diagnostics. */
export async function testRemoteHostConnection(rawEntry, {
  transport = defaultSshTransport,
  timeoutMs = 10_000,
} = {}) {
  const entry = normalizeRemoteHostEntry(rawEntry);
  const emptyCounts = { claude: 0, codex: 0, opencode: 0, antigravity: 0, gemini: 0, hermes: 0, kimicode: 0, dsh: 0 };
  if (!entry) return { ok: false, error: "Invalid SSH host configuration", claudeCount: 0, codexCount: 0, opencodeExists: false, sqliteAvailable: false, counts: emptyCounts };

  const claudeCmd = entry.claudeDir
    ? `_cd=$(expand_tilde ${shSingleQuote(entry.claudeDir)}); [ -d "$_cd/projects" ] && _cd="$_cd/projects"; [ -d "$_cd" ] && find "$_cd" -maxdepth 5 -type f -name '*.jsonl' 2>/dev/null | wc -l || echo 0`
    : '{ [ -d "$HOME/.claude/projects" ] && find "$HOME/.claude/projects" -maxdepth 5 -type f -name "*.jsonl" 2>/dev/null; [ -d "$HOME/.config/claude/projects" ] && find "$HOME/.config/claude/projects" -maxdepth 5 -type f -name "*.jsonl" 2>/dev/null; } | wc -l';
  const codexBase = entry.codexHome ? `_cx=$(expand_tilde ${shSingleQuote(entry.codexHome)})` : '_cx="${CODEX_HOME:-$HOME/.codex}"';
  const ocPath = entry.opencodeDb ? `_oc=$(expand_tilde ${shSingleQuote(entry.opencodeDb)})` : '_oc="$HOME/.local/share/opencode/opencode.db"';
  const hmBase = entry.hermesHome ? `_hm=$(expand_tilde ${shSingleQuote(entry.hermesHome)})` : '_hm="${HERMES_HOME:-$HOME/.hermes}"';
  const gmBase = entry.geminiHome ? `_gm=$(expand_tilde ${shSingleQuote(entry.geminiHome)})` : '_gm="${GEMINI_CLI_HOME:-$HOME/.gemini}"';
  const kimiCmd = entry.kimiHome
    ? `_km=$(expand_tilde ${shSingleQuote(entry.kimiHome)}); [ -d "$_km/sessions" ] && find "$_km/sessions" -maxdepth 5 -type f -name "wire.jsonl" 2>/dev/null | wc -l || echo 0`
    : '{ [ -d "${KIMI_CODE_HOME:-$HOME/.kimi-code}/sessions" ] && find "${KIMI_CODE_HOME:-$HOME/.kimi-code}/sessions" -maxdepth 5 -type f -name "wire.jsonl" 2>/dev/null; [ -d "${KIMI_HOME:-$HOME/.kimi}/sessions" ] && find "${KIMI_HOME:-$HOME/.kimi}/sessions" -maxdepth 5 -type f -name "wire.jsonl" 2>/dev/null; } | wc -l';

  const probe = [
    'expand_tilde() { case "$1" in "~") printf "%s" "$HOME" ;; "~/"*) printf "%s/%s" "$HOME" "${1#~/}" ;; *) printf "%s" "$1" ;; esac; }',
    `CC=$(${claudeCmd})`,
    codexBase,
    'CX=0; [ -d "$_cx/sessions" ] && CX=$(find "$_cx/sessions" -maxdepth 5 -type f -name "*.jsonl" 2>/dev/null | wc -l)',
    ocPath,
    'OC=0; [ -f "$_oc" ] && OC=1',
    'SQ=0; if command -v sqlite3 >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then SQ=1; fi',
    'AG=$({ [ -d "$HOME/.gemini/antigravity/brain" ] && find "$HOME/.gemini/antigravity/brain" -maxdepth 4 -type f -name "transcript.jsonl" -path "*/.system_generated/logs/transcript.jsonl" 2>/dev/null; [ -d "$HOME/.gemini/antigravity-cli/brain" ] && find "$HOME/.gemini/antigravity-cli/brain" -maxdepth 4 -type f -name "transcript.jsonl" -path "*/.system_generated/logs/transcript.jsonl" 2>/dev/null; } | wc -l)',
    gmBase,
    'GM=0; [ -d "$_gm/tmp" ] && GM=$(find "$_gm/tmp" -maxdepth 4 -type f \\( -path "*/chats/session-*.jsonl" -o -path "*/chats/session-*.json" \\) 2>/dev/null | wc -l)',
    hmBase,
    'HM=$({ [ -f "$_hm/state.db" ] && echo 1; for _p in "$_hm/profiles"/*/state.db; do [ -f "$_p" ] && echo 1; done; } | wc -l)',
    `KM=$(${kimiCmd})`,
    'DSH=0; [ -d "$HOME/.dsh/sessions" ] && DSH=$(find "$HOME/.dsh/sessions" -maxdepth 4 -type f \\( -name "*.jsonl" -o -name "*.jsonl.zstd" -o -name "*.jsonl.zst" \\) 2>/dev/null | wc -l)',
    'trim() { echo "$1" | tr -d " "; }',
    'printf "OK\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n" "$(trim "$CC")" "$(trim "$CX")" "$OC" "$SQ" "$(trim "$AG")" "$(trim "$GM")" "$(trim "$HM")" "$(trim "$KM")" "$(trim "$DSH")"',
  ].join("\n");

  const start = Date.now();
  const args = buildSshArgs(entry, "sh -s", { timeoutSec: Math.ceil(timeoutMs / 1000) });
  const res = await transport({ entry, args, stdin: `${probe}\n`, timeoutMs });
  const latencyMs = Date.now() - start;
  if (!res?.ok) {
    return {
      ok: false,
      latencyMs,
      error: String(res?.stderr || res?.error?.message || `SSH exited ${res?.code ?? "unknown"}`).trim(),
      claudeCount: 0,
      codexCount: 0,
      opencodeExists: false,
      sqliteAvailable: false,
      counts: emptyCounts,
    };
  }
  const text = Buffer.isBuffer(res.stdout) ? res.stdout.toString("utf8") : String(res.stdout || "");
  const line = text.split(/\r?\n/).find((l) => l.startsWith("OK\t")) || "";
  const parts = line.split("\t");
  const counts = {
    claude: Number(parts[1]) || 0,
    codex: Number(parts[2]) || 0,
    opencode: parts[3] === "1" ? 1 : 0,
    antigravity: Number(parts[5]) || 0,
    gemini: Number(parts[6]) || 0,
    hermes: Number(parts[7]) || 0,
    kimicode: Number(parts[8]) || 0,
    dsh: Number(parts[9]) || 0,
  };
  return {
    ok: Boolean(line),
    latencyMs,
    error: line ? "" : "Unexpected probe output",
    claudeCount: counts.claude,
    codexCount: counts.codex,
    opencodeExists: counts.opencode > 0,
    sqliteAvailable: parts[4] === "1",
    counts,
  };
}
