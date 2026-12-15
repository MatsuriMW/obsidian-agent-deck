[中文](Quick-Start) ｜ **English**

# Quick Start

Get your local AI agent sessions into Obsidian and complete your first "delegate from notes → write back to journal" loop in 3 minutes.

## 1. Install the Plugin

- **Community Plugins**: Open Obsidian Settings → Community plugins → Browse, search for **Agent Deck**, install and enable.
- **Manual Install**: Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/MatsuriMW/obsidian-agent-deck/releases), copy them into `<your vault>/.obsidian/plugins/agent-deck/`, and enable the plugin in Settings.
- Enabling the plugin installs its memory CLI and MCP scripts. External clients need Node.js to run them.
- Requirement: Obsidian **1.4.0+** on desktop (macOS / Windows); tablets/phones (recommended iPadOS 16.4+ / Android WebView 80+) run strictly as a **read & light-management companion mode** (journal folding, status toggling, boards, memory browsing, `todo4AI`), while core scanning & delegation remain desktop-only with no per-device mobile guarantee.

## 2. Zero-Dependency Tracking

On first launch, Agent Deck automatically detects installed clients on your machine and disables uninstalled ones to keep the UI clean:

1. Open the **Agent Deck** right-sidebar panel (the prominent **Quick capture / add staged task** bar below search lets you capture a thought or `todo4AI` task into today's journal without leaving your current note).
2. Under **Now**, group active focus sessions by **Project**, **Status** (waiting / unclaimed / running / error), or a flat **List**; dimmed secondary tasks live in the collapsible **Secondary** section at the bottom. You can also switch the sidebar top bar between **Overview** and **Projects** to organize local project folders, link project notes, and open each project's task board.
3. Whenever today's journal or your active note contains `- todo4AI ...` tasks, a compact **Staged (N)** strip appears at the top of the panel with one-click **Send next** and **Batch send** actions.
4. Click any session card to inspect its read-only conversation, jump back to the desktop client or terminal, or drag it onto a journal task line to bind it.
5. Open the **Collaboration Review Dashboard** to inspect your daily token heatmap, 24-hour rhythm & concurrency, agent/model breakdown, and project effort — 100% local, zero network calls, zero extra LLM calls.
6. Click **Manage** on the sidebar **Agents** panel to hide or disable unused clients; the 14-day chart legend automatically hides removed/disabled items while preserving all recorded bar time.

> **Tip**: Mark your 1–2 most-used clients as **Primary Agents** in Settings (primary agents scan full history; all others scan today only for speed).

## 3. Enable Automatic Journaling

1. In Settings → Recording → Journal and archives, verify your daily note path template (matches Obsidian Daily Notes or Nautilus Spiral). If no journal policy is configured yet and today's daily note is missing, a one-time setup modal (synced bidirectionally with Nautilus Spiral) lets you choose template auto-creation (including `{{ai}}` placement) or manual creation. **Auto-journal** is enabled by default; adjust tracked clients inside the collapsible **Which agents to record** drawer, choose detail level (**Brief / Standard / Detailed**), summary style, or a dedicated summarizer under **Task conclusions & summary model**, switch the default AI record layout (**Table** by default) or progress-bar token icons under **Display & maintenance**, and keep the default **Child `- ⏱` block** timing scheme under **Journal and archives → More settings** if you track upfront parent estimates.
2. New sessions throughout the day automatically match or create task lines in your daily note, syncing status (`DOING` / `TOREVIEW` / `DONE`), active time ranges, and per-round summaries, and flipping open entries to `DONE` within 30s when archived in the client. Resuming a previous day's session keeps the start-day entry intact and adds a lightweight `- 📎 Continued [[<start-day>#^blockId|Task title]] · ...` reference line in today's AI section (displaying live read-only round, state, step, and token progress, and auto-seeding a permanent 6-char anchor if the origin block lost its ID). Long responses are saved to linked notes.
3. Hand-edited titles, explicit inline progress markers, and manual prose are never overwritten.
4. From the daily journal header bar (available in both Editing and Reading views), adjust **Journal sort order**, toggle **Group by project**, or click `+ <Project>` under **Project folders not yet added** to add local folders discovered that day. From the journal bar's **More** menu, open **Wrap auto-log projects in [[Wiki]]** to format project prefixes as `[[Project]] -> Task name` and backfill past notes, or open **Work log** to generate Daily, Weekly, or Monthly narrative summaries.

## 4. Delegate Straight from Notes

From any task line or paragraph in your journal or notes, delegate in four ways:

1. **Paper-plane handle**: Click the paper-plane icon at the end of the current paragraph to preview context, choose project folder/permissions, and send. When active focus sessions reach the **Focus slot limit (default 3, configurable under Settings → Delegation → Multitasking & terminals)**, the modal shows a gentle notice and offers **Stage (todo4AI)**.
2. **Drag and drop**: Drag a list item onto an agent card in the sidebar.
3. **Inline `@` / `/` completion**: Type `@` to pick an agent and `/` to pick a model and reasoning effort.
4. **Staged queue (`todo4AI`) & batch dispatch**: Write `- todo4AI <task>` (or use the quick-capture bar / command with `⌘+Enter` / `Ctrl+Enter`), then use **Send next** or **Batch send** in the sidebar strip to preview and swap agents per row before dispatching.

Progress, follow-up questions (`❓` / `✍️ Answer: …`), and final conclusions write back directly beneath the same task line.

## 5. Next Steps

- **Streamlined 5-tab Settings with sticky TOC**: Delegation, Recording, Dreaming, Experiments, and About keep everyday controls upfront while low-frequency engineering knobs stay as safe defaults and context-dependent rows (API confirmation, SSH sync days, Steward check-in, Dreaming archive/sync) appear only when relevant; **About** places **Version and support** first alongside **Community** links (Douyin, hover-to-scan Xiaohongshu QR, Discord).

- **Project management & cross-note task board**: Organize local project folders in the sidebar **Projects** tab, link project notes (with optional reversible `AGENTS.local.md` symlink injection for Codex / DeepSeek Harness), and track daily journals alongside Vault review logs in a unified 5-column board — see [[Project Management\|Project-Management.en]].
- **In-place fractal board**: Any block with multiple direct child tasks shows a **Board N** button — click to toggle between outline and Kanban in place.
- **macOS menu bar helper**: Enable in Settings to access today's metrics and waiting sessions via `⌃⌥⌘D` with an optional **Pin** floating window (requires Xcode Command Line Tools).
- **Dreaming long-term memory & Memory Graph**: Optional and off by default; explore memories visually via `Open Memory Graph` (**Editorial** / **Observatory** themes) — see [[Long-Term Memory (Dreaming)\|Long-Term-Memory-Dreaming.en]].
- **Remote SSH server tracking (read-only)**: Add any host from `~/.ssh/config` under Settings → Recording → Sources & scanning → **SSH Remote Servers** and toggle any of the **8 supported CLIs** (Claude Code, Codex, OpenCode, Antigravity, Gemini CLI, Hermes, Kimi CLI, DSH) for passwordless incremental sync to `~/.agent-deck/remote-cache/`, with per-host filtering in the sidebar and Dashboard — see [[Supported Agents & Models\|Supported-Agents-and-Models.en]].
- **External Agent Access (MCP / CLI)**: Configure 9 external clients (Claude Code, Codex, Cursor, Antigravity, OpenCode, DeepSeek Harness, etc.) in one click under Settings → Experiments → **External Agent Access (MCP / CLI)**.
