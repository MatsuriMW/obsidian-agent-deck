[中文](FAQ-and-Troubleshooting) ｜ **English**

# FAQ & Troubleshooting

## 1. macOS says a CLI binary is not found (`claude`, `codex`, `mcode`, `t3`, `gemini`)

When Obsidian is launched from the macOS GUI (Dock / Spotlight), it often does not inherit the `PATH` configured in `.zshrc`.

- **Fix**: Run `which <binary>` in your terminal (e.g. `/opt/homebrew/bin/claude`), paste the full path into Settings → Delegation → Agent configuration, and click **Check**.
- Note: **Check** only verifies path and version; confirm login status directly inside the client or terminal.

## 2. Cursor or Trae sessions are not appearing

### Cursor
- Requires **Cursor 3.30.14+**.
- Install/update **Cursor Hooks** in Agent Deck Settings → Recording → More settings (writes to `~/.cursor/hooks.json`).
- Only tracks new sessions created after Hooks are enabled; supports `agent acp` background delegation when Cursor CLI (`agent` / `cursor-agent`) is installed, otherwise falls back to desktop copy-and-focus handoff.

### Trae (Trae CN / Global)
Because Trae's local `ModularData/ai-agent/database.db` is SQLCipher-encrypted (Agent Deck never decrypts it), tracking relies on Trae lifecycle hooks writing JSONL to `~/.agent-deck/trae-events/`. Prerequisites:
1. Open Obsidian Settings → Agent Deck → Recording → More settings → **Trae Hooks** and click **Install Hooks** (writes `~/.agent-deck/hooks/trae-hook.mjs` and merges `~/.trae-cn/hooks.json` / `~/.trae/hooks.json` using regex `matcher: ".*"`).
2. Open **Trae → Settings → Hooks**:
   - Turn on **Global Hooks** (disabled by default in Trae).
   - Switch **Hooks Command Execution Mode** to **Run Automatically Locally** (`host`) if sandbox mode blocks writes to `~/.agent-deck/trae-events/`.
3. **Restart Trae or start a new conversation** so Trae loads the hooks; past sessions before setup are not backfilled.
4. **Delegation**: Uses `traecli acp serve` when `traecli` is installed; with desktop-only installs, automatically falls back to copy-and-focus handoff (`Trae CN.app` / `Trae.app`) and claims the session once sent.

## 3. What is the current Windows support status?

Day-to-day testing is primarily on macOS. On Windows:
- **Adapted**: Core session tracking (reads local SQLite databases via Obsidian's built-in `node:sqlite` with no separate `sqlite3` install needed on Windows or macOS, falling back to the `sqlite3` CLI only on older runtimes), Dashboard, auto-journaling, memory library, fractal boards, background CLI/ACP delegation (with PowerShell `ProcessStartInfo` & npm `cmd-shim` resolution), and terminal delegation/resume (System Terminal, WezTerm, Warp, Alacritty, Tern, Herdr, and WSL tmux; System Terminal, WezTerm & WSL tmux verified on Windows Server 2025).
- **macOS-only / limited (degrades safely without errors on Windows)**: Desktop app window focusing for macOS-only launchers, Claude Desktop session tracking, and the menu bar helper.

Windows real-world feedback via [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues) is very welcome.

## 4. How do I configure API keys and Custom ACP env vars safely?

Never store plaintext API keys inside a synced Obsidian vault. Use:

- `env:OPENAI_API_KEY` — read from your system environment
- `secret:my_key_name` — read from local secure secret storage

## 5. Why do some sessions show `0` tokens or "Unavailable"?

Agent Deck enforces **honest accounting**: when a client's local logs or cloud sandbox do not expose per-message billed token counts (for example, **Trae Hooks** omit token/model fields, **Orca** only records window occupancy/estimates in `contextUsage`, plus **Grok Bot**, **Muse**, **Doubao Work**, some **Qoder** desktop records, and older **QwenWork** JSONL; **ChatCut** records real tokens from its isolated ACP transcripts when present and shows `0` otherwise), the plugin displays `0` or "Unavailable" rather than guessing from character counts.

## 6. Preventing Premature Empty Journals (Templater) & Cross-Day Continuation Refs

- **Journal policy / manual creation**: When today's daily note is missing and no policy is saved yet, a one-time modal (synced with Nautilus Spiral) lets you pick template auto-creation or **Manual creation**. In manual mode, background sync and Quick Capture both wait until your note exists instead of creating an empty file prematurely.
- **Cross-day continuation**: Resuming an earlier day's session preserves the start-day entry and merges active spans, appending only a lightweight `- 📎 Continued [[<start-day>#^blockId|Task title]] · ...` line to today's AI section (ensuring a permanent block anchor so clicks jump straight to that task line).

## 7. Why does dispatching warn "Focus has 3/3 active sessions"?

Agent Deck ships a soft **Focus slot limit** (default `3`) to prevent context-switching overload:
- You can still dispatch immediately from the modal, or click **Stage (todo4AI)** to save the task to **Staged (N)** and send it once a focus slot opens.
- Check **Dispatch as secondary concurrency (quiet alerts)** (or right-click a sidebar card → **Move to secondary**) for low-priority tasks so they don't occupy focus slots or interrupt with non-permission alerts.
- Adjust or disable the cap anytime under **Settings → Delegation → Multitasking & terminals → Focus slot limit**.

## 8. How do I track internal / enterprise-forked AI clients?

Open **Settings → Recording → Sources & scanning → Custom Tracking Sources**:
1. Click **Scan & Discover** first — Agent Deck checks hidden home directories, `Application Support` / `AppData`, `~/.config` / `~/.local/share`, and `~/.agent-deck/custom-events/` for compatible logs (forked Claude such as `Claude-3p`, QwenWork/OpenCode, **WorkBuddy AI**, Codex, **Pi / OpenClaw nested JSONL** such as Pi / Multica / AutoClaw / Hanako, DeepSeek CLI, multi-`sid` single files, and `.jsonl.zst` logs) while ignoring `agent-deck-autolog` export noise, so you can add them in one click. Clicking a session opens read-only in-app replay; if logs are older than 14 days, star the card (`☆`) as Primary or raise history days.
2. If your client uses a proprietary schema or encrypted storage, click **+ Add custom tracking source**, pick **Generic JSONL stream**, and click **Copy AI integration prompt** to give your client AI or coding assistant the exact target path and minimal JSONL / Hook format. See [[Supported Agents & Models\|Supported-Agents-and-Models.en]].

## 9. Why do ChatCut (or other non-primary agents) show today's sessions only and not older history?

To keep scanning fast, only agents starred (`☆`) as **Primary Agents** scan prior-day history; all other built-in clients scan sessions active today only.
- Click the `☆` star on the **ChatCut** card in the sidebar **Agents** panel (or mark it as Primary in Settings) to surface earlier sessions.
- If ChatCut stores data in a custom directory, set the `CHATCUT_DATA_DIR` environment variable and re-scan.

## 10. When are `^ad-*` block IDs and `<!-- ad-turn/... -->` comments cleaned up from daily notes?

Tracking anchors are cleaned based on **task completion or archival**, **not** merely when midnight passes:
- Once a task enters a completed state (`DONE` / `CANCELED` / `CANCELLED` / `FAILED`) or is archived, Agent Deck automatically strips generated `^ad-*` (and agent-prefixed) block IDs plus `<!-- ad-turn/clock/summary/cont:... -->` comments from that task.
- Entries that remain `TODO` / `DOING` / `PAUSED` / `TOREVIEW` keep their anchors across days so ongoing tracking stays attached.
- If an older entry is referenced by a cross-day `- 📎 Continued [[<start-day>#^blockId|...]]` line in another daily note, its origin anchor is preserved even after turning `DONE`.

## 11. How do I track AI agent sessions on remote SSH servers (and troubleshoot connection issues)?

Open **Settings → Recording → Sources & scanning → SSH Remote Servers** to track **8 CLIs** (**Claude Code, Codex, OpenCode, Antigravity, Gemini CLI, Hermes, Kimi CLI, and DSH**) incrementally over SSH:
- **Passwordless SSH requirement**: Agent Deck runs `ssh` non-interactively with `BatchMode=yes` and never stores passwords or private keys in your vault. First confirm in a local terminal that `ssh -o BatchMode=yes <host-or-alias> true` exits cleanly with status 0 (configure keys in `~/.ssh/config` or load them via `ssh-add` into `ssh-agent`).
- **OpenCode / Hermes SQLite snapshots**: Because OpenCode and Hermes store state in WAL-mode SQLite databases, make sure `sqlite3` (or `python3` with the standard `sqlite3` module) is installed on the remote server so safe online snapshots succeed.
- **Custom remote paths**: If your server overrides `CODEX_HOME`, `HERMES_HOME`, `GEMINI_CLI_HOME`, `KIMI_HOME`, or Claude/OpenCode paths, expand **Advanced options (remote path overrides & sync interval)** in the add-server modal (`~` paths are supported). See [[Supported Agents & Models\|Supported-Agents-and-Models.en]] for details.

## 12. Why is my project or journal task missing from the Project Task Board?

Check these four items:
1. **How the project is recognized**: The board lists projects registered in **Settings → Delegation → Routing and sending rules → Project folders**, Vault notes with `type: project` in frontmatter, and local folders discovered from tracked sessions. If you only added an empty folder via **Add project folder** in the sidebar **Projects** tab with no sessions yet, add `type: project` to its project note or register it in Settings.
2. **How tasks are attributed**:
   - Tasks inside the top-level project note always belong to that project.
   - Review/log notes inside an exclusive project folder (e.g. `MemoryOS/MemoryOS.md`) or an explicit `log-folder` belong automatically without per-file tags. If multiple project notes share one directory without `log-folder`, attribute tasks via `[[Project]]` (on the task, parent bullet, or heading) or `project:` / `project-folder:` frontmatter.
   - Daily journals are scanned across the latest 60 daily notes plus any older historical or future dated notes linked via wikilinks or backlinks.
3. **Privacy & exclusion filters**: Notes marked `private: true`, excluded folders, Templates / Templater folders, generated `Agent Deck/{派发,Answers,交接,工作日志,locales,记忆,共享记忆}` folders, and AI auto-log subtrees are excluded automatically.
4. **Unbound sessions**: Ensure **Include external sessions** is checked in the board filter bar. See [[Project Management\|Project-Management.en]] for the full attribution rules.

## 13. Why did enabling the Codex / DeepSeek Harness project note symlink fail or report a conflict?

Before creating `AGENTS.local.md` or touching `AGENTS.md`, Agent Deck runs strict safety checks so your existing rules are never clobbered:
- **Note eligibility**: The linked note must be a non-private (`private: true` is rejected), non-excluded Markdown file inside the Vault (remote SSH projects do not expose symlink injection).
- **Rule file conflicts**: Agent Deck refuses to write if the project root already has `AGENTS.override.md`, `CLAUDE.local.md`, an existing `CLAUDE.md` when `AGENTS.md` is absent (so creating `AGENTS.md` will not shadow fallback instructions), an unmanaged `AGENTS.local.md`, or a hand-edited managed prompt block.
- **Windows permissions**: Creating symlinks on Windows may require enabling **Developer Mode** in Windows Settings.
- **Clean removal**: Always toggle it off via **More project actions → Project note symlink…** before changing the linked note, moving the file, or marking it `private: true`. Removal restores `AGENTS.md` and deletes `AGENTS.local.md` without touching your original Vault note.

## 14. How to file a useful bug report

1. Open the Obsidian command palette and run **Export redacted diagnostics** (automatically redacts paths, keys, and sensitive text).
2. Submit an issue using the [Bug Report form](https://github.com/MatsuriMW/obsidian-agent-deck/issues/new?template=bug_report.yml) with your OS, Obsidian version, affected agent client, and diagnostic summary.

## 15. How does multi-device usage work with Obsidian Sync?

Agent Deck separates machine-local state from Vault-shared configuration so multiple computers (work, home desktop, laptop) and mobile devices sync cleanly:
- **Machine-local isolation**: `projectFolders`, `delegate.<agent>.path/cwd`, terminal preferences, custom tracking sources, and runtime state (`autoLogState`, `workLog`, `jobs`, etc.) live exclusively in `~/.agent-deck/state.sqlite` (creating a one-time read-only backup in `~/.agent-deck/backups/` on first split). Only shared settings and path-independent project metadata (`ui.sidebarProjects.sharedByName`) stay in `data.json`, hot-reloaded in place on external sync updates without redundant writes.
- **Conflict-free usage shards**: Each desktop writes only its own `usage-devices/<deviceId>.json` shard (while reading legacy `usage.json` read-only). Dashboard and mobile views merge shards deterministically and deduplicate identical session IDs across local logs and SSH remote tracking copies to prevent double-counting.
- **Journal & transcript boundaries**: Raw AI client transcripts remain local to each machine (use built-in SSH remote tracking to aggregate across hosts). Automatic `DONE` marker cleanup only touches locally owned sessions so another device's grace window is preserved, and write-conflict rollbacks restore `autoLogSeen`.
