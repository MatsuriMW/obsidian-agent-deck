[中文](Supported-Agents-and-Models) ｜ **English**

# Supported Agents & Models

Agent Deck is a local-first, vendor-neutral control deck: **read-only local session tracking + protocol-based background delegation**.

> Quick jump: [3. Capability Matrix](#3-full-22-built-in-agents--custom-acp-matrix) ｜ [4. Requirements & Setup](#4-requirements) ｜ [5. Known Limits](#5-known-limits--client-boundaries) ｜ [6. Custom ACP](#6-adding-custom-acp-agents) ｜ [7. Custom Tracking](#7-adding-internal--forked-clients-custom-tracking-sources) ｜ [8. SSH Remote Tracking](#8-ssh-remote-server-tracking-read-only)

## 1. Mainstream Model Coverage

Whether through local clients, custom ACP CLIs, or OpenAI-compatible APIs (used for summaries, tidying, and Dreaming), Agent Deck covers:

- **Global models**: Claude (Anthropic), GPT / Codex (OpenAI), Gemini (Google), Grok (xAI), etc.
- **Chinese models**: DeepSeek, Qwen (Alibaba Cloud), MiniMax, Kimi, Doubao, etc.
- **Local & aggregators**: Ollama, OpenRouter, and any OpenAI-compatible endpoint.

All token usage, cache hit rates, and model distributions are aggregated honestly in the Dashboard: **missing token data is shown as 0 or "Unavailable" — never estimated**.

## 2. First-Class Chinese Agent Ecosystem Tracking

Alongside global tools, Agent Deck ships dedicated local parsers and adapters for popular Chinese agent clients:

| Client | Local Data Source | Capabilities | Notes & Boundaries |
| --- | --- | --- | --- |
| **DeepSeek Harness** | `~/.dsh/sessions` (zstd) | Tracking + Background delegation (`dsh acp`) + Focus app | Delegated sessions may land in "Ungrouped" until the client refreshes |
| **MiniMax Code** | `$MINIMAX_DATA_DIR/v2/sqlite/runtime-state.sqlite` | Tracking + Background (`mcode acp`) + Desktop handoff + Terminal (`mcode`) | Desktop and `mcode` share the SQLite store; desktop-only installs track cleanly |
| **QwenWork (千问办公)** | 2.x `~/.qwenworkcn/.harness/*/qwenwork/qwenwork.db`; legacy JSONL | Desktop session tracking | Tracking only; 2.x has per-turn tokens & models; older logs without tokens show 0 |
| **Qoder** | `~/.qoder/projects` / desktop `main.sqlite` | Tracking + Background (`qodercli`) + Desktop copy handoff + Terminal | CLI and desktop DB are separate; missing desktop tokens show "Unavailable" |
| **WorkBuddy (China)** | `~/.workbuddy/projects` / `workbuddy.db` + `~/.codebuddy/projects` | Tracking + Desktop copy handoff + Background (`codebuddy --acp`) + Terminal (`codebuddy`) | China edition only; background delegation needs the CodeBuddy CLI and produces CLI sessions (tracked under WorkBuddy) that **do not appear in the desktop app**; without the CLI it falls back to copy handoff |
| **Kimi Code** | `~/.kimi-code/sessions` (`wire.jsonl` / v2 `agents/main/wire.jsonl` + `projects.json` / `state.json`) & `~/.kimi/sessions` | Tracking + Background (`kimi acp`) + Focus app | Supports v1.5 & v2 `wire.jsonl` turns, tool calls & exact token usage, plus `kimi acp` background delegation & in-app follow-up |
| **Doubao Work (豆包工作)** | `~/Library/Application Support/DoubaoWork/Default/IndexedDB/chrome_doubaowork-chat_0.indexeddb.leveldb` | Desktop session metadata tracking + Focus app | Tracks titles & active timestamps only; message bodies are encrypted in `sdk_storage` (never decrypted); tokens show "Unavailable" |
| **TeleAgent (星辰超级智能体)** | `~/.local/share/TeleAgent/users/*/teleagent.db` (plus `%LOCALAPPDATA%\TeleAgent` on Windows) | Tracking + copies the task and focuses the desktop app + reads the client database back to confirm a dispatch | Desktop client only, no CLI; the session store uses the legacy OpenCode `session`/`message`/`part` schema. Windows fills the task through UI Automation, Linux pastes through `xdotool` + clipboard |
| **Trae (Trae CN / Global)** | `~/.agent-deck/trae-events/*.jsonl` (collected via `~/.trae-cn/hooks.json` / `~/.trae/hooks.json`) | Tracking + Background (`traecli acp serve`) + Desktop copy handoff when CLI absent | Local `database.db` is SQLCipher-encrypted and never decrypted; requires installing Hooks from Settings and enabling "Global Hooks" + local execution mode in Trae |

> **Before you start**: **8 built-in clients do not support background delegation**: **QwenWork, Doubao Work, Grok Bot, Cindy, Orca, Muse, and ChatCut** are tracking-only, while **TeleAgent** supports desktop copy/fill handoff only (no background CLI). The **WorkBuddy** desktop app has no background interface either; background delegation needs the CodeBuddy CLI (those sessions do not show up in the desktop app). In addition, **Grok Build (formerly Cursor)** and **Trae (Trae CN / Global)** require installing and enabling Hooks in Settings and the client app before tracking works. Check [Section 3](#3-full-22-built-in-agents--custom-acp-matrix) and [Section 4](#4-requirements) below. Want another client supported? Open a [New Agent Support Request](https://github.com/MatsuriMW/obsidian-agent-deck/issues/new?template=agent_support.yml).

## 3. Full 22 Built-in Agents + Custom ACP Matrix

> **At a glance**: 8 clients have no background delegation — **Tracking only (7)**: QwenWork, Doubao Work, Grok Bot, Cindy, Orca, Muse, ChatCut; **Desktop handoff only (1)**: TeleAgent (WorkBuddy without the CodeBuddy CLI is handoff-only too). For clients requiring upfront Hooks or CLI installation, jump to [4. Requirements](#4-requirements).

| Agent | Session tracking | Background delegation | Desktop handoff | Terminal |
| --- | --- | --- | --- | --- |
| **Claude Code** | Yes | Yes | Yes (opens after first round) | Yes |
| **Codex** | Yes | Yes | Yes (opens after first round) | Yes |
| **DeepSeek Harness** | Yes | Yes | Focuses the client only | — |
| **Antigravity** | Yes (IDE + CLI) | Yes (official `agy` CLI) | No | Yes |
| **OpenCode** | Yes | Yes | Opens after first round | Yes |
| **Qoder** | Yes | Yes | Copies task and opens app | Yes |
| **Hermes Agent** | Yes | Yes | No (no desktop UI) | Yes |
| **MiniMax Code** | Yes | Yes (`mcode acp`) | Opens after first round | Yes (`mcode`) |
| **QwenWork (千问办公)** | Yes | No | No (tracking only) | — |
| **WorkBuddy** | Yes | Yes (`codebuddy --acp`; CLI sessions stay out of the desktop app) | Copies task and opens app; also used without the CLI | Yes |
| **Grok Build (formerly Cursor)** | Yes (Hooks `v3` required) | Yes (`agent acp`) | Copies & focuses app when CLI absent | — |
| **Trae** | Yes (Hooks `v2` required) | Yes (`traecli acp serve`) | Copies & focuses app when CLI absent | — |
| **Grok Bot** | Yes (per-Bot selection) | No | No (tracking only) | — |
| **T3 Code** | Yes (deduplicates delegated sessions) | Yes (`t3 thread`) | Focuses the client only | — |
| **Cindy** | Yes (deduplicates delegated sessions) | No | Deep link / focuses app (tracking only) | — |
| **Orca** | Yes (deduplicates delegated sessions) | No | Focuses the client only (tracking only) | — |
| **Muse** | Yes (per-stream selection) | No | No (tracking only) | — |
| **Kimi Code** | Yes (v1.5 + v2) | Yes (`kimi acp`) | Focuses client on fallback | — |
| **Doubao Work (豆包工作)** | Yes (session metadata) | No | Focuses the client only (tracking only) | — |
| **Gemini CLI** | Yes | Yes (`gemini --acp`) | No (no desktop UI) | Yes (`gemini --resume`) |
| **TeleAgent (星辰超级智能体)** | Yes | No | Copies task and opens app | — |
| **ChatCut** | Yes (plaintext chats + isolated ACP tokens) | No | Focuses the client only (tracking only) | — |
| **Custom ACP Agents** | Delegated sessions | Yes (any ACP CLI) | — | — |

## 4. Requirements

Tracking, task binding, and the Dashboard require **no extra dependencies** and make zero network calls. Install only the clients you plan to delegate to:

| Feature / Agent | What to install first |
| --- | --- |
| **Claude Code** | Claude Code CLI or desktop app, signed in |
| **Codex** | Codex CLI and desktop app, signed in |
| **DeepSeek Harness** | DeepSeek Harness client with a model and account configured |
| **Antigravity** | Standalone `agy` CLI, signed in (tracks both `~/.gemini/antigravity/brain` and `~/.gemini/antigravity-cli/brain`; background delegation and terminal handoff use the official `agy` CLI) |
| **OpenCode** | OpenCode desktop app or CLI |
| **Qoder** | Qoder CLI; desktop app for handoff only |
| **Hermes Agent** | Hermes CLI; nothing extra if you only track |
| **MiniMax Code** | MiniMax Code desktop app; `mcode` CLI for background delegation or terminal resume |
| **QwenWork (千问办公)** | QwenWork desktop app (tracking only) |
| **WorkBuddy** | China edition of WorkBuddy; CodeBuddy CLI (`codebuddy`) for background delegation and terminal use |
| **Grok Build (formerly Cursor)** | Grok Build (or Cursor 3.30.14+) desktop app with Hooks installed under Settings → Recording → Sources & scanning → More settings → Grok Build Hooks; Grok Build / Cursor CLI (`agent` / `cursor-agent`) for background ACP delegation |
| **Trae (Trae CN / Global)** | (1) Install Trae CN / Trae desktop app; (2) Click **Install Hooks** under Settings → Recording → Sources & scanning → More settings → Trae Hooks (writes `~/.trae-cn/hooks.json` / `~/.trae/hooks.json` with regex `matcher: ".*"`); (3) In **Trae → Settings → Hooks**, turn on **Global Hooks** (off by default) and set Hooks execution mode to **Run Automatically Locally** so the sandbox does not block writing `~/.agent-deck/trae-events/`; (4) Restart Trae or open a new session. Optional `traecli` CLI enables `traecli acp serve` background delegation |
| **Grok Bot** | Grok Bot desktop app, with desired Bots selected in settings |
| **T3 Code** | T3 Code desktop app; `t3` CLI for background delegation |
| **Cindy** | Cindy desktop app (tracking only; automatically deduplicates delegated underlying agent sessions) |
| **Orca** | Orca desktop app (tracking only; automatically deduplicates delegated underlying agent sessions) |
| **Muse** | Muse desktop app (tracking only) |
| **Kimi Code** | Kimi Code desktop app or `kimi` CLI (tracking & `kimi acp` background delegation) |
| **Doubao Work (豆包工作)** | Doubao Work desktop app (session metadata tracking only) |
| **Gemini CLI** | `@google/gemini-cli` (`gemini` CLI — supports tracking, `gemini --acp` background delegation & `gemini --resume`) |
| **TeleAgent (星辰超级智能体)** | TeleAgent desktop app (tracking, task copy/handoff and in-app dispatch; no CLI) |
| **ChatCut** | ChatCut desktop app (tracking only; click `☆` on its sidebar card to mark as Primary if you want prior-day sessions) |
| **Custom ACP Agents** | Any local ACP-compatible CLI configured under Settings → Delegation → Agent configuration → Custom ACP Agents |
| **Auto-journal / summaries / Dreaming** | Any signed-in local CLI, or an OpenAI-compatible API (DeepSeek, OpenAI, OpenRouter, Qwen, local Ollama, …) |
| **macOS menu bar** | Xcode Command Line Tools (`xcode-select --install`) |

> When Obsidian is launched from the macOS GUI, CLI binaries may not be on `PATH`; set the full path in Settings. The "Check" button only verifies path and version — confirm sign-in in the client itself.

## 5. Known Limits & Client Boundaries

1. **Windows desktop**. Windows supports session tracking (via built-in `node:sqlite`, no external `sqlite3` required), the dashboard, journal, memory, boards, background CLI/ACP delegation, and safe native argument forwarding (PowerShell `ProcessStartInfo` + npm `cmd-shim` resolution). Terminal delegation and resume offer System Terminal, WezTerm, Warp, Alacritty, Tern, Herdr, and WSL tmux (verified on Windows Server 2025 with System Terminal, WezTerm, and WSL tmux; Obsidian UI checks also ran on Windows 11 ARM64). The menu bar helper requires macOS. See the table above for per-agent desktop launch support and the [verification notes](https://github.com/MatsuriMW/obsidian-agent-deck/blob/main/docs/task-workflow.zh-CN.md) for the test scope.
2. **Tablet & mobile companion mode**. Tablets and phones (recommended **iPadOS 16.4+** / **Android WebView 80+**) run strictly in a **read & light-management companion mode** (journal record folding, status toggling, boards, memory browsing, and adding `todo4AI` tasks) over synced vault files and plugin data; local AI scanning, CLI/ACP delegation, SQLite/MCP, and the macOS menu bar remain desktop-only, with **no device-by-device mobile compatibility guarantee**.
3. **Delegation needs local clients**: Tasks run through your local CLI or desktop app; remote API keys cannot replace them, and the plugin never installs or signs in for you.
4. **Read-only conversation viewer**: The in-Obsidian modal is for reading, stopping an active turn, and saving archives. Supported sessions allow follow-ups via the task menu or Reply inbox; others continue in their native client.
5. **Per-client boundaries**:
   - **Grok Build (formerly Cursor)**: Tracks new sessions and subagent ownership via Hooks (`v3`, supporting Grok Build 3.30.14+ and legacy Cursor `composerHeaders` / `cursorDiskKV` metadata); when Grok Build / Cursor CLI (`agent` / `cursor-agent` / bundled `anysphere.cursor-agent-worker`) is installed, supports `agent acp` background delegation and in-app ACP follow-ups, otherwise falls back to desktop copy-and-focus handoff (no terminal handoff).
   - **Trae (Trae CN / Global)**: Local `ModularData/ai-agent/database.db` is SQLCipher-encrypted and never decrypted; tracking is purely Hook-driven. Users must enable "Global Hooks" (and preferably local execution mode) in Trae Settings → Hooks before new turns write to `~/.agent-deck/trae-events/`. Because Trae's hook stdin omits token and model fields, billed token usage honestly reads as `0`. Uses `traecli acp serve` when `traecli` is installed, or desktop copy-and-focus handoff otherwise.
   - **WorkBuddy**: China edition only; standalone `codebuddy` CLI does not share desktop sessions: background (`codebuddy --acp`) and terminal runs are grouped under WorkBuddy in Agent Deck but never appear in the desktop app.
   - **Qoder**: CLI and desktop databases are separate; missing desktop tokens show "Unavailable".
   - **Antigravity**: Tracks both IDE (`~/.gemini/antigravity/brain`) and standalone `agy` CLI (`~/.gemini/antigravity-cli/brain`) logs (both locally and over SSH Remote Servers), supports full in-app conversation replay and archiving from `transcript.jsonl`, syncs native titles and archive state from `annotations/*.pbtxt` (reopening unarchived sessions and cascading archive across `invoke_subagent` / `swarm` child sessions), filters out URLs (`https://...`) and internal `.gemini` state paths so project names stay accurate, and uses official `agy --input-format stream-json --output-format stream-json` over stdin for multiline/long background delegation, `--resume` follow-ups, and `agy -i` terminal handoff; IDE and CLI sessions are separate with no IDE window handoff, and exports omit tool results & internal reasoning.
   - **DeepSeek Harness**: Fast-moving client; delegated sessions may appear under "Ungrouped" until refreshed.
   - **OpenCode**: Background and desktop share sessions, though you still pick the session once in the app.
   - **Hermes Agent**: No desktop UI; inspect in Obsidian or resume in terminal. Background delegation spawns a single `hermes-acp` instance directly and **does not** route through a Default Agent or Hermes `kanban` orchestrator. Note that standalone `hermes-acp` only reads `HERMES_HOME` (defaulting to `~/.hermes`, i.e., the `default` profile) and neither parses `-p/--profile` nor follows `hermes profile use`, whereas terminal delegation (`hermes chat`) honors `hermes profile use`. Session tracking reads both `$HERMES_HOME/state.db` and `$HERMES_HOME/profiles/*/state.db`.
   - **MiniMax Code**: Desktop and `mcode` share SQLite storage; opening desktop still requires selecting the session once.
   - **QwenWork**: Tracking only; 2.x conversations are fully readable, older logs without tokens honestly show 0.
   - **Grok Bot**: Desktop only; cloud sandboxes without per-message tokens show "Unavailable", with no archive concept.
   - **T3 Code / Cindy / Orca aggregator deduplication**: Underlying Claude Code, Codex, OpenCode, or Antigravity sessions spawned by T3 Code, Cindy, or Orca are deduplicated across Daily Summary, Sidebar Now/Recent, Menu Bar, AutoLog, Sync, Dashboard, Handoff claiming, primary recommendation, and Security Audit so work is counted once under the aggregator; disabling the aggregator immediately surfaces the underlying sessions again.
   - **Cindy**: Read-only tracking from local `cindy-*.db` / `xdt-maker-*.db` (including Orca worker hierarchy, per-turn tokens, tool-use security audit, and `cindy://session/<id>` deep link); tracking only (no built-in delegation).
   - **Orca**: Read-only tracking from local `agent-session-domain.db` (supports `ORCA_DATA_DIR` / `ORCA_USER_DATA_DIR`, workspace directory resolution from `location.workspaceId`, and `orca://` focus); tracking only (no built-in delegation), while deduplicating underlying provider sessions. Because Orca's `contextUsage.used` only carries context-window occupancy/estimates, billed token totals honestly remain `0`.
   - **Muse**: Desktop only; cloud VM has no local tokens/models (kept as 0 / unavailable).
   - **Kimi Code**: Tracks both v1.5 & v2 `wire.jsonl` (`agents/main/wire.jsonl`) sessions with exact token usage, and supports `kimi acp` background delegation & in-app follow-up (or focuses desktop app on fallback).
   - **Doubao Work**: Read-only IndexedDB session list metadata (titles & timestamps); full message bodies remain encrypted in `sdk_storage` and are never decrypted.
   - **Gemini CLI**: Tracks `~/.gemini/tmp/*/chats/session-*.jsonl` (and legacy `.json`), strips `<session_context>` / `<hook_context>`, and supports `gemini --acp` delegation & `gemini --resume` terminal handoff (no desktop GUI).
   - **ChatCut**: Read-only tracking of ChatCut's plaintext project chats (`~/Library/Application Support/ChatCut/{project-locations.json,projects/*/project.chatcutproject/chats/*}` on macOS, `%APPDATA%\ChatCut` / `%LOCALAPPDATA%\ChatCut` on Windows, overridable via `CHATCUT_DATA_DIR`, supporting both v1 and v2 chat schemas plus `pending-replies/` running state) and real model/token usage from its isolated `acp-agents/provider-config/{codex,claude,antigravity}-acp` transcripts (completely separate from standalone `~/.codex`, `~/.claude`, or `~/.gemini`; never accesses credential/auth files and never estimates missing tokens — displays `0` when absent). Focuses the app via `chatcut://`; tracking only with no delegation or archive detection; non-primary agents scan today only, so click `☆` in the sidebar to see prior-day sessions.
   - **Unified native titles & 30s incremental sync**: Codex, Claude Desktop, Grok Build (formerly Cursor), OpenCode, QwenWork, Qoder, Hermes, MiniMax, TeleAgent, T3 Code, Cindy, and Orca all share generic placeholder-title filtering and 30s incremental detection for renames, archiving, and unarchiving.
6. **Terminal interaction**: The table-driven terminal registry covers 11 terminals (System Terminal, iTerm2, Warp, Ghostty, cmux, tmux, WezTerm, Kitty, Alacritty, Tern, Herdr) plus Windows `wt.exe`/`cmd.exe` fallbacks, though live visual interaction is verified on macOS with **Tern** and **Herdr** only; other terminals and real Windows UI testing remain unverified.
7. **Roadmap**: Visual pre-dispatch context preview, drift-proof references, real Windows UI verification & terminal support — see the [Roadmap](https://matsuri.site/portfolio/journal-workflow/#wishlist).

## 6. Adding Custom ACP Agents

For any local ACP-compatible CLI (such as Kiro, Mistral Vibe, etc.):

1. Open Settings → Delegation → Agent configuration → **Custom ACP Agents**.
2. Enter the ID, display name, binary path, and startup args.
3. Reference sensitive environment variables with `env:VAR_NAME` or `secret:KEY_NAME` so plaintext secrets never enter your vault.
4. Save to immediately use it via `@` mentions, permission guardrails, and in-app follow-ups.

### Example: Targeting a Specific Hermes Profile Agent

Because standalone `hermes-acp` ignores `hermes profile use` and does not accept `-p`, use one of the following three approaches to target a specific Hermes Profile:

1. **Dedicated `@id` per Profile (Recommended)**: Add an entry under Settings → Delegation → Agent configuration → **Custom ACP Agents** for each profile (for example, ID `hermes-work`):
   - **Option A**: Command `hermes-acp`, **Args empty**, Environment `HERMES_HOME=/Users/<username>/.hermes/profiles/<profile>` (use an absolute path rather than `~`).
   - **Option B**: Command `hermes`, Args `-p <profile> acp`.
   - Save, then mention `@hermes-work` on any task line to delegate directly to that profile.
2. **Switch the built-in Hermes card to one Profile**: Under the built-in `Hermes Agent → More settings`, set **Command path** to `hermes` and **Extra ACP args** to `-p <profile>` (runs `hermes acp -p <profile>`).
3. **Terminal-only default switch**: Run `hermes profile use <profile>` in your shell (applies to terminal `hermes chat` and `hermes acp`, not standalone `hermes-acp`).

## 7. Adding Internal / Forked Clients (Custom Tracking Sources)

If you use an enterprise-modified, community-forked, or custom local AI client (such as relocated Claude forks, WorkBuddy AI, Pi / OpenClaw derivatives, or an internal assistant) and only need **session tracking, auto-journaling, and in-app conversation replay** (without background delegation):

1. Open Settings → Recording → Sources & scanning → **Custom Tracking Sources** and click **Scan & Discover**:
   - Scans hidden home directories (up to `300`, covering `~/.pi`, `~/.multica`, `~/.openclaw-autoclaw`, `~/.hanako`, `~/.deepseek-cli`, `~/.workbuddy-ai/projects`, etc.), OS application data roots (`Application Support` / `AppData` / `~/.config` / `~/.local/share`, with an independent `400`-entry budget per root so one folder never starves others), and `~/.agent-deck/custom-events/`.
   - Automatically fingerprints **Claude JSONL / OpenCode·QwenWork SQLite / WorkBuddy JSONL / Codex JSONL / Generic JSONL** while skipping encrypted DBs, built-in client directories (including `ChatCut`), and `agent-deck-autolog` export noise; OpenCode SQLite checks that all 3 core tables exist so partial or unrelated DBs are ignored.
   - Walks up to **8 levels deep** for forked **Claude Desktop / Cowork 3P** builds (such as `Claude-3p`) and automatically ignores shadow `audit.jsonl` files when sibling `.claude/projects/` transcripts exist.
2. Or click **+ Add custom tracking source** to configure manually:
   - **Browse & auto-detect**: Click **Browse** next to the path field to pick a folder; Agent Deck inspects up to 8 directory levels and the first 20 log lines (showing `50+` when truncated) to fill the format, ID, and display name.
   - **Bespoke / heavily modified / Hook-based clients**: Pick `Generic JSONL stream` (defaults to `~/.agent-deck/custom-events/<id>/*.jsonl`) and click **Copy AI integration prompt** to paste a ready-to-use spec to your client AI or coding assistant.
3. **Supported formats & boundaries**:
   - In addition to minimal records (`{"sid":"...","role":"user"|"assistant","text":"...","at":1770000000000}`) and `SessionStart` / `UserPromptSubmit` / `PreToolUse` / `Stop` hook stdin JSON, `Generic JSONL` natively parses **Pi / OpenClaw nested `message` JSONL** (tested on **Pi**, **Multica**, **AutoClaw / OpenClaw**, and **Hanako**), **header-first session JSONL** (such as **DeepSeek CLI** / Gemini CLI forks), **multi-`sid` single-file JSONL** (isolating per-session state, rounds, and replay), and `.jsonl.zst` / `.jsonl.zstd` compressed logs.
   - Adding, editing, or deleting a source immediately triggers a forced rescan, late-created directories attach watchers automatically, and each card shows live file and history-window diagnostics (click `☆` on a card to star it as Primary if its logs are older than the 14-day default window).
   - **Boundaries**: Custom tracking sources support read-only tracking, auto-journaling, macOS menu bar display, and in-app read-only `ConversationModal` replay (the "Open in client" button is hidden), with no background delegation; proprietary SQLite or non-chat trace logs must still be exported to `generic-jsonl` via a hook or script; encrypted DBs are never decrypted. For the 8 built-in remote CLIs, use **Section 8 (SSH Remote Server Tracking)** below; custom or forked remote clients can still sync logs locally via `rsync` and connect as Custom Tracking Sources.

## 8. SSH Remote Server Tracking (Read-Only)

If you run AI coding CLIs on cloud devboxes, remote Linux GPU servers, or containers, Agent Deck can pull their session logs into Obsidian without custom `rsync` cron jobs:

1. **Setup & passwordless auth**:
   - Open Settings → Recording → Sources & scanning → **SSH Remote Servers** and click **+ Add SSH Server** to pick an existing host alias from `~/.ssh/config` or enter `alias` / `user@host`.
   - Connections reuse your local `~/.ssh/config` and `ssh-agent` (`BatchMode=yes` with connect/alive timeouts); **passwords and private keys are never stored in your vault**.
   - Click **Test connection** in the modal to probe session counts across supported CLIs and verify whether `sqlite3` / `python3` is available remotely.
2. **Incremental sync & isolated cache**:
   - Sync runs per host on a configurable schedule (`Advanced options`), fetching only files changed within the active history window: text logs (JSONL / JSON / `.jsonl.zstd`) use **byte-offset incremental appends** (re-syncing cleanly on truncation), while SQLite databases run in strict read-only mode (`sqlite3 -readonly` / `python3` `mode=ro`) for **WAL-safe snapshots**.
   - Mirrored files live under `~/.agent-deck/remote-cache/<hostId>/`. Offline hosts trigger exponential backoff with error badges in Settings, and deleting a host automatically purges its cache folder.
3. **Supported remote CLIs (8 total) & path overrides** (leave Advanced options blank to use defaults):
   - **Claude Code**: `~/.claude/projects`, `~/.config/claude/projects` (overridable Claude directory)
   - **Codex**: `${CODEX_HOME:-$HOME/.codex}` (overridable `CODEX_HOME`)
   - **OpenCode**: `~/.local/share/opencode/opencode.db` (WAL-safe snapshot; overridable DB path)
   - **Antigravity**: `~/.gemini/antigravity/brain` & `~/.gemini/antigravity-cli/brain` (`transcript.jsonl`, `task.md`, `annotations/*.pbtxt`)
   - **Gemini CLI**: `${GEMINI_CLI_HOME:-$HOME/.gemini}/tmp/*/chats/session-*.{json,jsonl}` (overridable Gemini directory)
   - **Hermes Agent**: `${HERMES_HOME:-$HOME/.hermes}/{state.db,profiles/*/state.db}` (WAL-safe snapshot; overridable `HERMES_HOME`)
   - **Kimi CLI**: `${KIMI_CODE_HOME:-$HOME/.kimi-code}/sessions` & `${KIMI_HOME:-$HOME/.kimi}/sessions` (overridable Kimi directory)
   - **DeepSeek Harness (DSH)**: `~/.dsh/sessions/*.jsonl{.zstd,.zst}`
4. **UI presentation & read-only boundary**:
   - **Host filter & namespace separation**: Whenever at least one remote server is configured, a **Host filter** (All hosts / Local / each remote host) appears in the sidebar (**Now / Recent**) and the Collaboration Review Dashboard. Remote project groups and auto-logged journal titles carry a `<Host>:<Project>` prefix so same-named local and remote repos never collide.
   - **Read-only viewer**: Remote session cards and conversation modals display a host badge and support full transcript reading and note archiving, while hiding local client launch, terminal resume, and delegation actions.
