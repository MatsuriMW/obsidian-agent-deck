// Read-only SSH incremental log sync for remote CLI agents.
// Reuses user's ~/.ssh/config & ssh-agent without storing credentials or deploying remote daemons.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { cleanEnv, findInPathDirs } from "./cli-env.js";
import { appendFileWithRetrySync, isPathInsideDir, readEnvPath, sanitizeWinPathSegment, splitEnvPath, writeAtomicSync } from "./platform.js";
import { killChildProcess } from "./security.js";
import {
  REMOTE_AGENT_SET,
  REMOTE_SQLITE_AGENTS,
  REMOTE_TRACKING_AGENTS,
  cleanRemoteOverridePath,
  isSafeRelPath,
  listRemoteHosts,
  normalizeRemoteHostEntry,
  remoteHostCacheDir,
  validateSshHost,
} from "./remote-ssh-config.js";

export {
  REMOTE_AGENT_SPECS,
  REMOTE_TRACKING_AGENTS,
  collectHostChoices,
  formatHostProjectLabel,
  listRemoteHosts,
  matchesHostFilter,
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
  remoteKimiCodeDirGroups,
  resolveRemoteHostForPath,
  suggestRemoteHostId,
  validateSshHost,
} from "./remote-ssh-config.js";

const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const MAX_STDOUT_BYTES = 64 * 1024 * 1024;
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
  claudeDir = "",
  codexHome = "",
  opencodeDb = "",
  hermesHome = "",
  geminiHome = "",
  kimiHome = "",
} = {}) {
  const active = new Set((Array.isArray(agents) ? agents : REMOTE_TRACKING_AGENTS).filter((a) => REMOTE_AGENT_SET.has(a)));
  const cleanDays = Math.max(1, Math.min(365, Math.round(Number(days) || 14)));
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
    "expand_tilde() { case \"$1\" in '~') printf '%s' \"$HOME\" ;; '~/'*) printf '%s/%s' \"$HOME\" \"${1#~/}\" ;; *) printf '%s' \"$1\" ;; esac; }",
    "file_mtime() { date -r \"$1\" +%s 2>/dev/null || stat -c %Y \"$1\" 2>/dev/null || stat -f %m \"$1\" 2>/dev/null || echo 0; }",
    "emit_one_file() {",
    "  _ag=\"$1\"; _rel=\"$2\"; _f=\"$3\"",
    "  [ -f \"$_f\" ] || return 0",
    "  _sz=$(wc -c < \"$_f\" 2>/dev/null | tr -d ' ')",
    "  case \"$_sz\" in ''|*[!0-9]*) return 0 ;; esac",
    "  _off=$(awk -F '\t' -v a=\"$_ag\" -v r=\"$_rel\" '$1==\"J\" && $2==a && $3==r { print $4; exit }' \"$TMPD/manifest\")",
    "  case \"$_off\" in ''|*[!0-9]*) _off=0 ;; esac",
    "  [ \"$_sz\" -eq \"$_off\" ] && return 0",
    "  _start=$_off",
    "  [ \"$_sz\" -lt \"$_off\" ] && _start=0",
    `  if [ $((_sz - _start)) -gt ${MAX_FRAME_BYTES} ]; then _start=$((_sz - ${MAX_FRAME_BYTES})); fi`,
    "  tail -c +$((_start + 1)) \"$_f\" > \"$TMPD/chunk\" 2>/dev/null || return 0",
    "  _len=$(wc -c < \"$TMPD/chunk\" | tr -d ' ')",
    "  printf 'F\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_start\" \"$_len\"",
    "  cat \"$TMPD/chunk\"",
    "  printf '\\n'",
    "}",
    "emit_whole_file() {",
    "  _ag=\"$1\"; _rel=\"$2\"; _f=\"$3\"",
    "  [ -f \"$_f\" ] || return 0",
    "  _sz=$(wc -c < \"$_f\" 2>/dev/null | tr -d ' ')",
    "  case \"$_sz\" in ''|*[!0-9]*) return 0 ;; esac",
    `  [ "$_sz" -le ${MAX_FRAME_BYTES} ] || return 0`,
    "  _mt=$(file_mtime \"$_f\")",
    "  _st=\"${_sz}:${_mt}\"",
    "  _prev=$(awk -F '\t' -v a=\"$_ag\" -v r=\"$_rel\" '$1==\"W\" && $2==a && $3==r { print $4; exit }' \"$TMPD/manifest\")",
    "  [ \"$_st\" = \"$_prev\" ] && return 0",
    "  printf 'W\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_st\" \"$_sz\"",
    "  cat \"$_f\"",
    "  printf '\\n'",
    "}",
    "emit_jsonl_dir() {",
    "  _ag=\"$1\"; _tag=\"$2\"; _dir=\"$3\"",
    "  [ -d \"$_dir\" ] || return 0",
    "  _dir=${_dir%/}",
    `  find "$_dir" -maxdepth 5 -type f -name '*.jsonl' -mtime -${cleanDays} 2>/dev/null | while IFS= read -r _f; do`,
    "    _sub=${_f#\"$_dir\"/}",
    "    emit_one_file \"$_ag\" \"$_tag/$_sub\" \"$_f\"",
    "  done",
    "}",
    "emit_sqlite_db() {",
    "  _ag=\"$1\"; _rel=\"$2\"; _db=\"$3\"",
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
    "  if command -v sqlite3 >/dev/null 2>&1; then",
    "    sqlite3 -readonly \"$_db\" \".timeout 2000\" \".backup '$_bk'\" 2>/dev/null || { rm -f \"$_bk\"; sqlite3 \"$_db\" \".timeout 2000\" \".backup '$_bk'\" 2>/dev/null; } || cp \"$_db\" \"$_bk\"",
    "  elif command -v python3 >/dev/null 2>&1; then",
    "    python3 -c \"import sqlite3,sys; s=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True,timeout=2); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()\" \"$_db\" \"$_bk\" 2>/dev/null || cp \"$_db\" \"$_bk\"",
    "  else",
    "    cp \"$_db\" \"$_bk\"",
    "  fi",
    "  if [ -f \"$_bk\" ] && gzip -c \"$_bk\" > \"$TMPD/bk.db.gz\" 2>/dev/null; then",
    "    _gzlen=$(wc -c < \"$TMPD/bk.db.gz\" | tr -d ' ')",
    `    if [ "$_gzlen" -le ${MAX_FRAME_BYTES} ]; then`,
    "      printf 'B\\t%s\\t%s\\t%s\\t%s\\n' \"$_ag\" \"$_rel\" \"$_stamp\" \"$_gzlen\"",
    "      cat \"$TMPD/bk.db.gz\"",
    "      printf '\\n'",
    "    fi",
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

  lines.push('printf "DONE\\n"');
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

  return { files, wholes, binaries, errors, completed };
}

/** Build safe argv for `ssh` without shell interpolation or option injection. */
export function buildSshArgs(entry, remoteCommand, {
  platform = process.platform,
  tmpDir = os.tmpdir(),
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
    const tag = crypto.createHash("sha256").update(String(entry?.id || host)).digest("hex").slice(0, 8);
    const sockName = `ad-${tag}`;
    // Keep ControlPath <= 84 bytes so OpenSSH's +17-byte temp suffix fits macOS's 104-byte sun_path limit.
    let ctrlPath = path.join(tmpDir, sockName);
    if (ctrlPath.length > 84) {
      const uid = typeof process.getuid === "function" ? process.getuid() : 0;
      const shortDir = `/tmp/ad-${uid}`;
      try { fs.mkdirSync(shortDir, { recursive: true, mode: 0o700 }); } catch {}
      ctrlPath = path.join(shortDir, sockName);
    }
    args.push(
      "-o", "ControlMaster=auto",
      "-o", "ControlPersist=120",
      "-o", `ControlPath=${ctrlPath}`,
    );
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

function splitManifestKey(key, validAgents = REMOTE_AGENT_SET) {
  const sep = key.indexOf(":");
  if (sep <= 0) return null;
  const agent = key.slice(0, sep);
  const relPath = key.slice(sep + 1);
  if (!validAgents.has(agent) || !isSafeRelPath(relPath)) return null;
  return { agent, relPath };
}

function readSyncManifest(manifestFile, hostDir = "") {
  let manifest = { files: {}, stamps: {}, sqlite: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    const rawSqlite = parsed?.sqlite && typeof parsed.sqlite === "object" ? { ...parsed.sqlite } : {};
    if (typeof rawSqlite.opencode === "string") {
      rawSqlite["opencode:opencode.db"] = rawSqlite.opencode;
      delete rawSqlite.opencode;
    }
    manifest = {
      files: parsed?.files && typeof parsed.files === "object" ? { ...parsed.files } : {},
      stamps: parsed?.stamps && typeof parsed.stamps === "object" ? { ...parsed.stamps } : {},
      sqlite: rawSqlite,
    };
  } catch {
    return manifest;
  }
  if (!hostDir) return manifest;
  for (const [key, offset] of Object.entries(manifest.files)) {
    const parts = splitManifestKey(key);
    if (!parts) { delete manifest.files[key]; continue; }
    const target = path.join(hostDir, parts.agent, ...parts.relPath.split("/"));
    if (!isPathInsideDir(target, hostDir)) { delete manifest.files[key]; continue; }
    try {
      if (fs.statSync(target).size !== offset) delete manifest.files[key];
    } catch {
      delete manifest.files[key];
    }
  }
  for (const bucketName of ["stamps", "sqlite"]) {
    const valid = bucketName === "sqlite" ? REMOTE_SQLITE_AGENTS : REMOTE_AGENT_SET;
    const bucket = manifest[bucketName];
    for (const key of Object.keys(bucket)) {
      const parts = splitManifestKey(key, valid);
      if (!parts) { delete bucket[key]; continue; }
      const target = path.join(hostDir, parts.agent, ...parts.relPath.split("/"));
      if (!isPathInsideDir(target, hostDir) || !fs.existsSync(target)) delete bucket[key];
    }
  }
  return manifest;
}

function serializeManifestInput(manifest) {
  const lines = [];
  for (const [key, offset] of Object.entries(manifest.files || {})) {
    const parts = splitManifestKey(key);
    if (!parts) continue;
    const cleanOff = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    lines.push(`J\t${parts.agent}\t${parts.relPath}\t${cleanOff}`);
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

export function winSafeRelParts(relPath, platform = process.platform) {
  const parts = String(relPath || "").split("/");
  if (platform !== "win32") return parts;
  return parts.map((seg) => sanitizeWinPathSegment(seg));
}

function applyParsedSyncFrames(hostDir, manifest, parsed, platform = process.platform) {
  let updatedFiles = 0;
  let updatedDbs = 0;
  for (const f of parsed.files) {
    try {
      const target = path.join(hostDir, f.agent, ...winSafeRelParts(f.relPath, platform));
      if (!isPathInsideDir(target, hostDir)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      let curSize = 0;
      try {
        curSize = fs.statSync(target).size;
      } catch { /* new file */ }
      if (f.offset === 0 || curSize !== f.offset) {
        writeAtomicSync(target, f.data);
      } else if (f.data.length > 0) {
        appendFileWithRetrySync(target, f.data);
      }
      let nextSize = f.offset + f.data.length;
      try {
        nextSize = fs.statSync(target).size;
      } catch { /* fallback */ }
      manifest.files[`${f.agent}:${f.relPath}`] = nextSize;
      updatedFiles += 1;
    } catch { /* skip locked or invalid frame */ }
  }

  for (const w of parsed.wholes || []) {
    try {
      const target = path.join(hostDir, w.agent, ...winSafeRelParts(w.relPath, platform));
      if (!isPathInsideDir(target, hostDir)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeAtomicSync(target, w.data);
      if (w.stamp) manifest.stamps[`${w.agent}:${w.relPath}`] = w.stamp;
      updatedFiles += 1;
    } catch { /* skip locked or invalid frame */ }
  }

  for (const b of parsed.binaries) {
    if (!REMOTE_SQLITE_AGENTS.has(b.agent) || !isSafeRelPath(b.relPath)) continue;
    try {
      const target = path.join(hostDir, b.agent, ...winSafeRelParts(b.relPath, platform));
      if (!isPathInsideDir(target, hostDir)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeAtomicSync(target, gunzipSync(b.gzipData));
      if (b.stamp) manifest.sqlite[`${b.agent}:${b.relPath}`] = b.stamp;
      updatedDbs += 1;
    } catch { /* skip locked or invalid frame */ }
  }
  return { updatedFiles, updatedDbs };
}

function buildOfflineState(entry, prev, now, errMsg) {
  const consecutiveErrors = (prev?.consecutiveErrors || 0) + 1;
  const backoff = BACKOFF_STEPS_MS[Math.min(consecutiveErrors - 1, BACKOFF_STEPS_MS.length - 1)];
  return {
    id: entry.id,
    host: entry.host,
    label: entry.label,
    status: "offline",
    lastSyncAt: prev?.lastSyncAt || 0,
    lastAttemptAt: now,
    nextRetryAt: now + backoff,
    consecutiveErrors,
    lastError: errMsg,
    updatedFiles: prev?.updatedFiles || 0,
    updatedDbs: prev?.updatedDbs || 0,
  };
}

/** Incrementally sync a single configured SSH host into its local mirror cache. */
export async function syncRemoteHost(rawEntry, {
  homeDir = "",
  force = false,
  onlyAgent = "",
  sinceDays = 14,
  transport = defaultSshTransport,
  now = Date.now(),
  stateMap = null,
  timeoutMs = 20_000,
} = {}) {
  const entry = normalizeRemoteHostEntry(rawEntry);
  if (!entry || !entry.enabled) return null;

  const prev = stateMap?.get?.(entry.id) || null;
  if (!force && prev) {
    if (prev.nextRetryAt && now < prev.nextRetryAt) return prev;
    if (prev.status === "ok" && prev.lastSyncAt && (now - prev.lastSyncAt) < entry.syncIntervalSec * 1000) {
      return prev;
    }
  }

  const agents = onlyAgent
    ? entry.agents.filter((a) => a === onlyAgent)
    : entry.agents;
  if (!agents.length) {
    const skipped = { ...(prev || {}), id: entry.id, host: entry.host, label: entry.label, status: prev?.status || "idle" };
    stateMap?.set?.(entry.id, skipped);
    return skipped;
  }

  const hostDir = remoteHostCacheDir(entry.id, { homeDir });
  fs.mkdirSync(hostDir, { recursive: true });
  const manifestFile = path.join(hostDir, ".sync-manifest.json");
  const manifest = readSyncManifest(manifestFile, hostDir);
  const script = buildRemoteSyncScript({
    agents,
    days: sinceDays,
    claudeDir: entry.claudeDir,
    codexHome: entry.codexHome,
    opencodeDb: entry.opencodeDb,
    hermesHome: entry.hermesHome,
    geminiHome: entry.geminiHome,
    kimiHome: entry.kimiHome,
  });
  const args = buildSshArgs(entry, "sh -s");
  const stdin = packRemoteShellStdin(script, serializeManifestInput(manifest));

  let res;
  try {
    res = await transport({ entry, args, stdin, timeoutMs });
  } catch (err) {
    res = { ok: false, code: null, stdout: Buffer.alloc(0), stderr: String(err?.message || err), error: err };
  }

  if (!res?.ok) {
    const errMsg = String(res?.stderr || res?.error?.message || `SSH exited ${res?.code ?? "unknown"}`).trim().slice(0, 240);
    const nextState = buildOfflineState(entry, prev, now, errMsg);
    stateMap?.set?.(entry.id, nextState);
    return nextState;
  }

  const parsed = parseRemoteSyncStream(res.stdout);
  if (!parsed.completed && parsed.errors.length && !parsed.files.length && !(parsed.wholes?.length) && !parsed.binaries.length) {
    const nextState = buildOfflineState(entry, prev, now, parsed.errors[0]);
    stateMap?.set?.(entry.id, nextState);
    return nextState;
  }

  const { updatedFiles, updatedDbs } = applyParsedSyncFrames(hostDir, manifest, parsed);
  writeAtomicSync(manifestFile, JSON.stringify(manifest));

  const nextState = {
    id: entry.id,
    host: entry.host,
    label: entry.label,
    status: "ok",
    lastSyncAt: now,
    lastAttemptAt: now,
    nextRetryAt: 0,
    consecutiveErrors: 0,
    lastError: parsed.errors[0] || "",
    updatedFiles,
    updatedDbs,
  };
  stateMap?.set?.(entry.id, nextState);
  return nextState;
}

/** Sync all enabled remote hosts with bounded concurrency (max 3). */
export async function syncRemoteHosts(settings, opts = {}) {
  const hosts = listRemoteHosts(settings).filter((h) => h.enabled);
  const stateMap = opts.stateMap instanceof Map ? opts.stateMap : new Map();
  if (!hosts.length) return stateMap;

  const limit = Math.max(1, Math.min(4, Number(opts.concurrency) || 3));
  let idx = 0;
  const runNext = async () => {
    while (idx < hosts.length) {
      const entry = hosts[idx++];
      await syncRemoteHost(entry, { ...opts, stateMap });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, hosts.length) }, () => runNext()));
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
