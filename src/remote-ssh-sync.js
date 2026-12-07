// Read-only SSH incremental log sync for remote CLI agents.
// Reuses user's ~/.ssh/config & ssh-agent without storing credentials or deploying remote daemons.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { cleanEnv, findInPathDirs } from "./cli-env.js";
import { appendFileWithRetrySync, isPathInsideDir, readEnvPath, splitEnvPath, writeAtomicSync } from "./platform.js";
import { killChildProcess } from "./security.js";
import {
  REMOTE_AGENT_SET,
  REMOTE_SQLITE_AGENTS,
  REMOTE_TRACKING_AGENTS,
  buildUsedTargetMap,
  buildWireManifestWithRejected,
  bumpRejectedBackoff,
  cleanRemoteOverridePath,
  emptyRejected,
  isCaseInsensitiveDir,
  isSafeRelPath,
  listRemoteHosts,
  normalizeFileCursor,
  normalizeRemoteHostEntry,
  prioritizeDeferredHosts,
  purgeRemoteHostCache,
  readSyncManifest,
  recordRejectedUpdates,
  remoteHostCacheDir,
  remoteHostSourceSignature,
  resolveMirrorRelPath,
  resolveRemoteHostSyncOutcome,
  selectDueRejectedKey,
  serializeManifestForDisk,
  serializeManifestInput,
  validateSshHost,
} from "./remote-ssh-config.js";

export {
  REMOTE_AGENT_SPECS,
  REMOTE_MANIFEST_VERSION,
  REMOTE_SSH_PROTOCOL_VERSION,
  REMOTE_TRACKING_AGENTS,
  collectHostChoices,
  ensureRemoteHostCachePurged,
  formatHostProjectLabel,
  isCaseInsensitiveDir,
  isRemoteCacheSourceMatched,
  listRemoteHosts,
  matchesHostFilter,
  migrateLegacyRemoteHostIds,
  normalizeRemoteHostEntry,
  normalizeRemoteHostId,
  parseSshConfigHosts,
  purgeRemoteHostCache,
  remoteAgentLabel,
  remoteCacheRoot,
  remoteCodexDirs,
  remoteGeminiDirs,
  remoteHostCacheDir,
  remoteHostDatabases,
  remoteHostLabel,
  remoteHostRoots,
  remoteHostSourceSignature,
  remoteKimiCodeDirGroups,
  resolveRemoteHostForPath,
  suggestRemoteHostId,
  validateSshHost,
  winSafeRelParts,
} from "./remote-ssh-config.js";

const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_STDOUT_BYTES = 64 * 1024 * 1024;
const DEFAULT_BATCH_BUDGET_BYTES = 48 * 1024 * 1024;
const DEFAULT_MAX_BATCHES = 8;
const DEFAULT_SYNC_BUDGET_MS = 55_000;
const MAX_SQLITE_UNZIP_BYTES = 128 * 1024 * 1024;
const BACKOFF_STEPS_MS = [30_000, 60_000, 120_000, 300_000];

function shSingleQuote(val) {
  return `'${String(val ?? "").replace(/'/g, `'\\''`)}'`;
}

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

/**
 * Pack a POSIX `sh` sync script together with its manifest into a single `stdin` payload
 * for `sh -s`, avoiding Windows `CreateProcess` argv length, newline, and quote-escaping pitfalls.
 */
export function packRemoteShellStdin(script, manifestStdin = "") {
  const cleanManifest = String(manifestStdin || "").replace(/\r\n/g, "\n");
  let marker = "";
  do {
    marker = `__AD_MANIFEST_${crypto.randomBytes(6).toString("hex")}__`;
  } while (cleanManifest.includes(marker) || script.includes(marker));
  const body = cleanManifest
    ? (cleanManifest.endsWith("\n") ? cleanManifest : `${cleanManifest}\n`)
    : "";
  const heredoc = `cat <<'${marker}' > "$TMPD/manifest"\n${body}${marker}`;
  const packed = script.replace('cat > "$TMPD/manifest"', heredoc);
  return packed.endsWith("\n") ? packed : `${packed}\n`;
}

/**
 * Build a portable POSIX `sh` script that reads a local sync manifest from stdin
 * and emits binary-framed incremental JSONL deltas, whole metadata files, and gzipped SQLite snapshots.
 */
export function buildRemoteSyncScript({
  agents = REMOTE_TRACKING_AGENTS,
  days = 14,
  maxBatchBytes = DEFAULT_BATCH_BUDGET_BYTES,
  claudeDir = "",
  codexHome = "",
  opencodeDb = "",
  hermesHome = "",
  geminiHome = "",
  kimiHome = "",
} = {}) {
  const active = new Set((Array.isArray(agents) ? agents : REMOTE_TRACKING_AGENTS).filter((a) => REMOTE_AGENT_SET.has(a)));
  const cleanDays = Math.max(1, Math.min(365, Math.round(Number(days) || 14)));
  const cleanBatchBytes = Math.max(1, Math.min(MAX_STDOUT_BYTES, Math.round(Number(maxBatchBytes) || DEFAULT_BATCH_BUDGET_BYTES)));
  const claudeOverride = cleanRemoteOverridePath(claudeDir);
  const codexOverride = cleanRemoteOverridePath(codexHome);
  const opencodeOverride = cleanRemoteOverridePath(opencodeDb);
  const hermesOverride = cleanRemoteOverridePath(hermesHome);
  const geminiOverride = cleanRemoteOverridePath(geminiHome);
  const kimiOverride = cleanRemoteOverridePath(kimiHome);

  const lines = [
    "set -u",
    "TMPD=$(mktemp -d 2>/dev/null || mktemp -d -t adsync)",
    "trap 'rm -rf \"$TMPD\"' EXIT INT TERM",
    "cat > \"$TMPD/manifest\"",
    "echo 0 > \"$TMPD/sent\"",
    "can_fit_budget() {",
    "  _need=\"$1\"",
    "  [ -f \"$TMPD/more\" ] && return 1",
    "  _cur=$(cat \"$TMPD/sent\" 2>/dev/null || echo 0)",
    "  case \"$_cur\" in ''|*[!0-9]*) _cur=0 ;; esac",
    `  if [ "$_cur" -gt 0 ] && [ $((_cur + _need + 5)) -gt ${cleanBatchBytes} ]; then`,
    "    : > \"$TMPD/more\"",
    "    return 1",
    "  fi",
    "  return 0",
    "}",
    "add_budget() {",
    "  _cur=$(cat \"$TMPD/sent\" 2>/dev/null || echo 0)",
    "  case \"$_cur\" in ''|*[!0-9]*) _cur=0 ;; esac",
    "  echo $((_cur + $1)) > \"$TMPD/sent\"",
    "}",
    "emit_err() {",
    "  _fmt=\"$1\"; shift",
    "  printf \"E\\t${_fmt}\\n\" \"$@\" > \"$TMPD/hdr\"",
    "  _elen=$(wc -c < \"$TMPD/hdr\" | tr -d ' ')",
    "  can_fit_budget \"$_elen\" || return 0",
    "  cat \"$TMPD/hdr\"; add_budget \"$_elen\"",
    "}",
    "expand_tilde() { case \"$1\" in '~') printf '%s' \"$HOME\" ;; '~/'*) printf '%s/%s' \"$HOME\" \"${1#~/}\" ;; *) printf '%s' \"$1\" ;; esac; }",
    "file_mtime() { date -r \"$1\" +%s 2>/dev/null || stat -c %Y \"$1\" 2>/dev/null || stat -f %m \"$1\" 2>/dev/null || echo 0; }",
    "emit_one_file() {",
    "  _ag=\"$1\"; _rel=\"$2\"; _f=\"$3\"",
    "  [ -f \"$TMPD/more\" ] && return 0",
    "  [ -f \"$_f\" ] || return 0",
    "  _sz=$(wc -c < \"$_f\" 2>/dev/null | tr -d ' ')",
    "  case \"$_sz\" in ''|*[!0-9]*) return 0 ;; esac",
    "  _off=$(awk -F '\t' -v a=\"$_ag\" -v r=\"$_rel\" '$1==\"J\" && $2==a && $3==r { print $4; exit }' \"$TMPD/manifest\")",
    "  case \"$_off\" in ''|*[!0-9]*) _off=0 ;; esac",
    "  [ \"$_sz\" -eq \"$_off\" ] && return 0",
    "  _start=$_off",
    "  [ \"$_sz\" -lt \"$_off\" ] && _start=0",
    `  if [ $((_sz - _start)) -gt ${MAX_FRAME_BYTES} ]; then _start=$((_sz - ${MAX_FRAME_BYTES})); fi`,
    "  _est=$((_sz - _start))",
    "  printf 'F\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_start\" \"$_est\" > \"$TMPD/hdr\"",
    "  _hlen=$(wc -c < \"$TMPD/hdr\" | tr -d ' ')",
    "  can_fit_budget $((_hlen + _est + 1)) || return 0",
    "  tail -c +$((_start + 1)) \"$_f\" > \"$TMPD/chunk\" 2>/dev/null || return 0",
    "  _len=$(wc -c < \"$TMPD/chunk\" | tr -d ' ')",
    "  printf 'F\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_start\" \"$_len\" > \"$TMPD/hdr\"",
    "  _hlen=$(wc -c < \"$TMPD/hdr\" | tr -d ' '); _tot=$((_hlen + _len + 1))",
    "  can_fit_budget \"$_tot\" || return 0",
    "  cat \"$TMPD/hdr\" \"$TMPD/chunk\"; printf '\\n'; add_budget \"$_tot\"",
    "}",
    "emit_whole_file() {",
    "  _ag=\"$1\"; _rel=\"$2\"; _f=\"$3\"",
    "  [ -f \"$TMPD/more\" ] && return 0",
    "  [ -f \"$_f\" ] || return 0",
    "  _sz=$(wc -c < \"$_f\" 2>/dev/null | tr -d ' ')",
    "  case \"$_sz\" in ''|*[!0-9]*) return 0 ;; esac",
    "  _mt=$(file_mtime \"$_f\")",
    "  _st=\"${_sz}:${_mt}\"",
    "  _prev=$(awk -F '\t' -v a=\"$_ag\" -v r=\"$_rel\" '$1==\"W\" && $2==a && $3==r { print $4; exit }' \"$TMPD/manifest\")",
    "  [ \"$_st\" = \"$_prev\" ] && return 0",
    `  if [ "$_sz" -gt ${MAX_FRAME_BYTES} ]; then`,
    "    emit_err 'Mirror metadata exceeded frame limit for %s:%s' \"$_ag\" \"$_rel\"",
    "    return 0",
    "  fi",
    "  printf 'W\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_st\" \"$_sz\" > \"$TMPD/hdr\"",
    "  _hlen=$(wc -c < \"$TMPD/hdr\" | tr -d ' '); _tot=$((_hlen + _sz + 1))",
    "  can_fit_budget \"$_tot\" || return 0",
    "  cat \"$TMPD/hdr\" \"$_f\"; printf '\\n'; add_budget \"$_tot\"",
    "}",
    "emit_jsonl_dir() {",
    "  _ag=\"$1\"; _tag=\"$2\"; _dir=\"$3\"",
    "  [ -f \"$TMPD/more\" ] && return 0",
    "  [ -d \"$_dir\" ] || return 0",
    "  _dir=${_dir%/}",
    `  find "$_dir" -maxdepth 5 -type f -name '*.jsonl' -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
    "    [ -f \"$TMPD/more\" ] && break",
    "    _sub=${_f#\"$_dir\"/}",
    "    emit_one_file \"$_ag\" \"$_tag/$_sub\" \"$_f\"",
    "  done",
    "}",
    "emit_sqlite_db() {",
    "  _ag=\"$1\"; _rel=\"$2\"; _db=\"$3\"",
    "  [ -f \"$TMPD/more\" ] && return 0",
    "  [ -f \"$_db\" ] || return 0",
    "  _s1=$(wc -c < \"$_db\" 2>/dev/null | tr -d ' ')",
    "  _s2=0; [ -f \"${_db}-wal\" ] && _s2=$(wc -c < \"${_db}-wal\" 2>/dev/null | tr -d ' ')",
    "  case \"$_s2\" in ''|*[!0-9]*) _s2=0 ;; esac",
    "  _m1=$(file_mtime \"$_db\")",
    "  _m2=0; [ \"$_s2\" -gt 0 ] && _m2=$(file_mtime \"${_db}-wal\")",
    "  _stamp=\"${_s1}:${_m1}:${_s2}:${_m2}\"",
    "  _prev=$(awk -F '\t' -v a=\"$_ag\" -v r=\"$_rel\" '$1==\"S\" && $2==a && $3==r { print $4; exit }' \"$TMPD/manifest\")",
    "  [ \"$_stamp\" = \"$_prev\" ] && return 0",
    "  _bk=\"$TMPD/bk.db\"; rm -f \"$_bk\" \"$TMPD/bk.db.gz\"",
    "  _ok=0",
    "  if command -v sqlite3 >/dev/null 2>&1; then",
    "    if sqlite3 -readonly \"$_db\" \".timeout 2000\" \".backup '$_bk'\" 2>/dev/null; then",
    "      _ok=1",
    "    else",
    "      rm -f \"$_bk\"",
    "    fi",
    "  fi",
    "  if [ \"$_ok\" -eq 0 ] && command -v python3 >/dev/null 2>&1; then",
    "    if python3 -c \"import sqlite3,sys,urllib.request; s=sqlite3.connect('file:'+urllib.request.pathname2url(sys.argv[1])+'?mode=ro',uri=True,timeout=2); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()\" \"$_db\" \"$_bk\" 2>/dev/null; then",
    "      _ok=1",
    "    else",
    "      rm -f \"$_bk\"",
    "    fi",
    "  fi",
  "  if [ \"$_ok\" -eq 0 ] || [ ! -f \"$_bk\" ]; then",
    "    emit_err 'SQLite read-only snapshot failed for %s:%s' \"$_ag\" \"$_rel\"",
    "    return 0",
    "  fi",
    "  if gzip -c \"$_bk\" > \"$TMPD/bk.db.gz\" 2>/dev/null; then",
    "    _gzlen=$(wc -c < \"$TMPD/bk.db.gz\" | tr -d ' ')",
    `    if [ "$_gzlen" -le ${MAX_FRAME_BYTES} ]; then`,
    "      printf 'B\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_stamp\" \"$_gzlen\" > \"$TMPD/hdr\"",
    "      _hlen=$(wc -c < \"$TMPD/hdr\" | tr -d ' '); _tot=$((_hlen + _gzlen + 1))",
    "      can_fit_budget \"$_tot\" || return 0",
    "      cat \"$TMPD/hdr\" \"$TMPD/bk.db.gz\"; printf '\\n'; add_budget \"$_tot\"",
    "    else",
    "      emit_err 'SQLite compressed snapshot exceeded frame limit for %s:%s' \"$_ag\" \"$_rel\"",
    "    fi",
    "  else",
    "    emit_err 'SQLite snapshot compression failed for %s:%s' \"$_ag\" \"$_rel\"",
    "  fi",
    "}",
  ];

  if (active.has("claude")) {
    if (claudeOverride) {
      lines.push(
        `_cd=$(expand_tilde ${shSingleQuote(claudeOverride)})`,
        'if [ -d "$_cd/projects" ]; then emit_jsonl_dir claude default "$_cd/projects"; else emit_jsonl_dir claude default "$_cd"; fi',
      );
    } else {
      lines.push(
        'emit_jsonl_dir claude default "$HOME/.claude/projects"',
        'emit_jsonl_dir claude config "$HOME/.config/claude/projects"',
      );
    }
  }

  if (active.has("codex")) {
    lines.push(codexOverride ? `_cx=$(expand_tilde ${shSingleQuote(codexOverride)})` : '_cx="${CODEX_HOME:-$HOME/.codex}"');
    lines.push(
      'emit_jsonl_dir codex sessions "$_cx/sessions"',
      'emit_jsonl_dir codex archived_sessions "$_cx/archived_sessions"',
      'emit_one_file codex session_index.jsonl "$_cx/session_index.jsonl"',
    );
  }

  if (active.has("opencode")) {
    lines.push(opencodeOverride ? `_oc=$(expand_tilde ${shSingleQuote(opencodeOverride)})` : '_oc="$HOME/.local/share/opencode/opencode.db"');
    lines.push('emit_sqlite_db opencode opencode.db "$_oc"');
  }

  if (active.has("antigravity")) {
    lines.push(
      'emit_ag_dir() {',
      '  _tag="$1"; _dir="$2"',
      '  [ -d "$_dir" ] || return 0',
      '  _dir=${_dir%/}',
      `  find "$_dir" -maxdepth 4 -type f -name 'transcript.jsonl' -path '*/.system_generated/logs/transcript.jsonl' -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$_dir"/}',
      '    emit_one_file antigravity "$_tag/$_sub" "$_f"',
      '  done',
      '}',
      'emit_ag_dir ide/brain "$HOME/.gemini/antigravity/brain"',
      'emit_ag_dir cli/brain "$HOME/.gemini/antigravity-cli/brain"',
    );
  }

  if (active.has("gemini")) {
    lines.push(geminiOverride ? `_gm=$(expand_tilde ${shSingleQuote(geminiOverride)})` : '_gm="${GEMINI_CLI_HOME:-$HOME/.gemini}"');
    lines.push(
      '_gm=${_gm%/}',
      'emit_whole_file gemini projects.json "$_gm/projects.json"',
      'if [ -d "$_gm/tmp" ]; then',
      `  find "$_gm/tmp" -maxdepth 3 -type f -name '.project_root' 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$_gm"/}; emit_whole_file gemini "$_sub" "$_f"',
      '  done',
      `  find "$_gm/tmp" -maxdepth 4 -type f -path '*/chats/session-*.jsonl' -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$_gm"/}; emit_one_file gemini "$_sub" "$_f"',
      '  done',
      `  find "$_gm/tmp" -maxdepth 4 -type f -path '*/chats/session-*.json' -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$_gm"/}; emit_whole_file gemini "$_sub" "$_f"',
      '  done',
      'fi',
    );
  }

  if (active.has("hermes")) {
    lines.push(hermesOverride ? `_hm=$(expand_tilde ${shSingleQuote(hermesOverride)})` : '_hm="${HERMES_HOME:-$HOME/.hermes}"');
    lines.push(
      '_hm=${_hm%/}',
      'emit_sqlite_db hermes state.db "$_hm/state.db"',
      'for _p in "$_hm/profiles"/*/state.db; do',
      '  [ -f "$_p" ] || continue',
      '  _pn=$(basename "$(dirname "$_p")")',
      '  emit_sqlite_db hermes "profiles/$_pn/state.db" "$_p"',
      'done',
    );
  }

  if (active.has("kimicode")) {
    lines.push(
      'emit_kimi_dir() {',
      '  _tag="$1"; _dir="$2"',
      '  [ -d "$_dir" ] || return 0',
      '  _dir=${_dir%/}',
      '  emit_whole_file kimicode "$_tag/projects.json" "$_dir/projects.json"',
      '  emit_whole_file kimicode "$_tag/workspaces.json" "$_dir/workspaces.json"',
      '  emit_whole_file kimicode "$_tag/kimi.json" "$_dir/kimi.json"',
      '  [ -d "$_dir/sessions" ] || return 0',
      `  find "$_dir/sessions" -maxdepth 5 -type f -name 'wire.jsonl' -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$_dir"/}; emit_one_file kimicode "$_tag/$_sub" "$_f"',
      '  done',
      `  find "$_dir/sessions" -maxdepth 5 -type f \\( -name 'state.json' -o -name 'metadata.json' \\) -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$_dir"/}; emit_whole_file kimicode "$_tag/$_sub" "$_f"',
      '  done',
      '}',
      ...(kimiOverride
        ? [`_km=$(expand_tilde ${shSingleQuote(kimiOverride)})`, 'emit_kimi_dir cli "$_km"']
        : ['emit_kimi_dir code "${KIMI_CODE_HOME:-$HOME/.kimi-code}"', 'emit_kimi_dir cli "${KIMI_HOME:-$HOME/.kimi}"']),
    );
  }

  if (active.has("dsh")) {
    lines.push(
      'if [ -d "$HOME/.dsh/sessions" ]; then',
      '  emit_jsonl_dir dsh sessions "$HOME/.dsh/sessions"',
      `  find "$HOME/.dsh/sessions" -maxdepth 4 -type f \\( -name '*.jsonl.zstd' -o -name '*.jsonl.zst' \\) -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
      '    _sub=${_f#"$HOME/.dsh/sessions"/}; emit_whole_file dsh "sessions/$_sub" "$_f"',
      '  done',
      'fi',
    );
  }

  lines.push('if [ -f "$TMPD/more" ]; then printf "MORE\\n"; else printf "DONE\\n"; fi');
  return lines.join("\n");
}

/** Parse binary-framed stdout returned by `buildRemoteSyncScript()`. */
export function parseRemoteSyncStream(rawInput) {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput || "");
  const files = [];
  const wholes = [];
  const binaries = [];
  const errors = [];
  let completed = false;
  let hasMore = false;
  let pos = 0;

  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const line = buf.subarray(pos, nl).toString("utf8").replace(/\r$/, "");
    pos = nl + 1;
    if (!line) continue;
    if (line === "DONE") {
      completed = true;
      break;
    }
    if (line === "MORE") {
      hasMore = true;
      break;
    }
    if (line.startsWith("E\t")) {
      errors.push(line.slice(2));
      continue;
    }
    const tag = line[0];
    if ((tag === "F" || tag === "W" || tag === "B") && line[1] === "\t") {
      const parts = line.split("\t");
      if (parts.length < 5) {
        errors.push(`Malformed ${tag} frame header: ${line}`);
        break;
      }
      const [, agent, relPath, metaRaw, lenRaw] = parts;
      const offset = tag === "F" ? Number(metaRaw) : 0;
      const len = Number(lenRaw);
      const badOffset = tag === "F" && (!Number.isInteger(offset) || offset < 0);
      const agentValid = tag === "B" ? REMOTE_SQLITE_AGENTS.has(agent) : REMOTE_AGENT_SET.has(agent);
      if (
        !agentValid
        || !isSafeRelPath(relPath)
        || badOffset
        || !Number.isInteger(len) || len < 0 || len > MAX_FRAME_BYTES
      ) {
        errors.push(`Invalid ${tag} frame metadata: ${agent}:${relPath}`);
        if (Number.isInteger(len) && len >= 0 && pos + len <= buf.length) {
          pos += len;
          if (buf[pos] === 10) pos += 1;
          continue;
        }
        break;
      }
      if (pos + len > buf.length) {
        errors.push(`Truncated ${tag} frame payload for ${relPath}`);
        break;
      }
      const payload = Buffer.from(buf.subarray(pos, pos + len));
      pos += len;
      if (buf[pos] === 10) pos += 1;
      if (tag === "F") files.push({ agent, relPath, offset, data: payload });
      else if (tag === "W") wholes.push({ agent, relPath, stamp: String(metaRaw || ""), data: payload });
      else binaries.push({ agent, relPath, stamp: String(metaRaw || ""), gzipData: payload });
    }
  }

  return { files, wholes, binaries, errors, completed, hasMore };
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

function extractErrorAgent(msg) {
  const m = /(?:for|metadata:)\s+([a-z0-9_-]+):/i.exec(String(msg || ""));
  const ag = m ? m[1].toLowerCase() : "";
  return REMOTE_AGENT_SET.has(ag) ? ag : "";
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
