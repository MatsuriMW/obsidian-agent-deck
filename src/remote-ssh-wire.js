// POSIX sh incremental sync script builder and binary-framed stdout stream parser
// for read-only SSH remote agent tracking.

import crypto from "node:crypto";
import {
  REMOTE_AGENT_SET,
  REMOTE_SQLITE_AGENTS,
  REMOTE_TRACKING_AGENTS,
  cleanRemoteOverridePath,
  isSafeRelPath,
} from "./remote-ssh-config.js";

const MAX_FRAME_BYTES = 32 * 1024 * 1024;
export const MAX_STDOUT_BYTES = 64 * 1024 * 1024;
export const DEFAULT_BATCH_BUDGET_BYTES = 48 * 1024 * 1024;

export function shSingleQuote(val) {
  return `'${String(val ?? "").replace(/'/g, `'\\''`)}'`;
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

export function extractErrorAgent(msg) {
  const m = /(?:for|metadata:)\s+([a-z0-9_-]+):/i.exec(String(msg || ""));
  const ag = m ? m[1].toLowerCase() : "";
  return REMOTE_AGENT_SET.has(ag) ? ag : "";
}
