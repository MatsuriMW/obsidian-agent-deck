// Interactive showcase & "What's New" note generator and one-shot view preset seeder.
// Pure module: zero dependency on Obsidian, DOM, or session scanners.
//
// Layout invariant: ALWAYS place "What's New" (latest release highlights + visuals + "Try it now")
// right after the 2-line Quick Start callout and the auto-generated foldable TOC callout, written
// in plain, user-friendly language (zero internal code jargon), followed by the interactive sandbox sections.

import { demoPath, resolveDataPaths, starterGuidePath } from "../data-paths.js";
import { currentLanguage } from "../i18n.js";

export const SHOWCASE_VERSION = "1.10.0";
const SHOWCASE_RELEASE_FLOOR = "1.13.29";

export const IMG_CDN_BASE = "https://matsuri.site/images/agent-deck-guide";
export const LEGACY_IMG_CDN_BASE = "https://cdn.jsdelivr.net/gh/MatsuriMW/images@main/agent-deck-guide";
// Offline verification mirrors for showcase-only screenshots:
// assets/shadow/sidebar-project-task-board.webp
// assets/shadow/attention-ruler-time-axis.webp
// assets/shadow/attention-ruler-search-projection.webp
// assets/shadow/project-board-focus-review.webp
// assets/shadow/project-board-rules-sync.webp
// assets/shadow/project-board-context-menu.webp
// assets/shadow/project-board-lightweight-logs.webp
// assets/shadow/project-board-multi-source.webp

function parseVerTuple(version) {
  const clean = String(version || "").trim().replace(/^v/i, "").split(/[-+]/)[0];
  if (!clean) return null;
  const parts = clean.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0], parts[1], parts[2] || 0];
}

function cmpVer(a, b) {
  const pa = parseVerTuple(a);
  const pb = parseVerTuple(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function majorMinorOf(version) {
  const parts = parseVerTuple(version);
  if (!parts) return "";
  return `${parts[0]}.${parts[1]}`;
}

export function shouldOpenShowcaseForVersion(currentVersion, seenVersion, { floor = SHOWCASE_RELEASE_FLOOR } = {}) {
  const cur = majorMinorOf(currentVersion);
  if (!cur) return false;
  const seen = majorMinorOf(seenVersion);
  if (!seen) return true;
  if (floor && cmpVer(currentVersion, floor) >= 0 && cmpVer(seenVersion, floor) < 0) return true;
  return cur !== seen;
}

export const SHOWCASE_BOARD_KEY = "ad-demo-board";
export const SHOWCASE_MIRROR_SOURCE_KEY = "ad-demo-src";
export const STARTER_RECORD_KEY = "ad-starter-record";
export const SHOWCASE_RECORD_KEYS = {
  table: "ad-demo-table",
  cards: "ad-demo-cards",
  timeline: "ad-demo-timeline",
  outline: "ad-demo-outline",
};

export function showcasePath(lang = currentLanguage(), settings) {
  return demoPath(settings, lang === "en", SHOWCASE_VERSION);
}

export function starterPath(lang = currentLanguage(), settings) {
  return starterGuidePath(settings, lang === "en");
}

export function applyStarterDefaults(settings, { force = false } = {}) {
  if (!settings || typeof settings !== "object") return false;
  let changed = false;
  const recordViews = (settings.aiRecordViews ||= {});
  if (force || !Object.hasOwn(recordViews, STARTER_RECORD_KEY)) {
    recordViews[STARTER_RECORD_KEY] = "table";
    changed = true;
  }
  const expanded = (settings.aiRecordExpanded ||= {});
  const closed = (settings.aiRecordClosed ||= {});
  if (force) {
    if (closed[STARTER_RECORD_KEY]) { delete closed[STARTER_RECORD_KEY]; changed = true; }
    if (!expanded[STARTER_RECORD_KEY]) { expanded[STARTER_RECORD_KEY] = true; changed = true; }
  } else if (!Object.hasOwn(expanded, STARTER_RECORD_KEY) && !Object.hasOwn(closed, STARTER_RECORD_KEY)) {
    expanded[STARTER_RECORD_KEY] = true;
    changed = true;
  }
  const ui = (settings.ui ||= {});
  if (!Object.hasOwn(ui, "deferJournalSetupPrompt")) {
    ui.deferJournalSetupPrompt = true;
    changed = true;
  }
  return changed;
}

export function applyShowcaseDefaults(settings, { force = false } = {}) {
  if (!settings || typeof settings !== "object") return false;
  let changed = false;

  const boardViews = (settings.taskBoardViews ||= {});
  if (force || !Object.hasOwn(boardViews, SHOWCASE_BOARD_KEY)) {
    boardViews[SHOWCASE_BOARD_KEY] = { mode: "board", groupBy: "children", zoomStack: [] };
    changed = true;
  }

  const recordViews = (settings.aiRecordViews ||= {});
  const desiredViews = {
    [SHOWCASE_RECORD_KEYS.outline]: "outline",
    [SHOWCASE_RECORD_KEYS.table]: "table",
    [SHOWCASE_RECORD_KEYS.cards]: "cards",
    [SHOWCASE_RECORD_KEYS.timeline]: "timeline",
  };
  for (const [key, mode] of Object.entries(desiredViews)) {
    if (force || !Object.hasOwn(recordViews, key)) {
      recordViews[key] = mode;
      changed = true;
    }
  }

  const expanded = (settings.aiRecordExpanded ||= {});
  const closed = (settings.aiRecordClosed ||= {});
  for (const key of Object.values(SHOWCASE_RECORD_KEYS)) {
    if (force) {
      if (closed[key]) { delete closed[key]; changed = true; }
      if (!expanded[key]) { expanded[key] = true; changed = true; }
    } else if (!Object.hasOwn(expanded, key) && !Object.hasOwn(closed, key)) {
      expanded[key] = true;
      changed = true;
    }
  }

  return changed;
}

function withShowcaseToc(lines, lang) {
  const sections = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = line.match(/^(#{2,3})\s+(.+?)\s*$/);
    if (!m) continue;
    if (m[1].length === 2) sections.push({ h2: m[2], children: [] });
    else if (sections.length) sections.at(-1).children.push(m[2]);
  }
  const firstH2 = lines.findIndex((l) => /^##\s+/.test(l));
  if (!sections.length || firstH2 < 0) return lines;

  const formatEntry = (level, text) => {
    const target = text.replace(/[#|^[\]]+/g, " ").replace(/\s+/g, " ").trim();
    const display = text.replace(/\|/g, "\\|");
    return `> ${level === 2 ? "" : "  "}- [[#${target}|${display}]]`;
  };
  const sectionEntries = (sec) => [formatEntry(2, sec.h2), ...sec.children.map((c) => formatEntry(3, c))];

  const whatsNew = sections[0];
  const community = sections.length >= 2 ? sections.at(-1) : null;
  const sandbox = sections.slice(1, community ? -1 : undefined);
  const label = (en, tw, zh) => (lang === "en" ? en : lang === "zh-TW" ? tw : zh);

  const blocks = [
    [
      `> [!summary]+ ${label("Table of Contents · What's New", "目錄 · 本期新功能", "目录 · 本期新功能")}`,
      ...sectionEntries(whatsNew),
    ],
  ];
  if (sandbox.length) {
    const endNum = 1 + sandbox.length;
    blocks.push([
      `> [!summary]- ${label(`Table of Contents · Interactive Sandbox (2–${endNum})`, `目錄 · 互動練習區（2–${endNum}）`, `目录 · 互动练习区（2–${endNum}）`)}`,
      ...sandbox.flatMap(sectionEntries),
    ]);
  }
  if (community) {
    blocks.push([
      `> [!summary]+ ${label("Table of Contents · Community", "目錄 · 用戶群", "目录 · 用户群")}`,
      ...sectionEntries(community),
    ]);
  }
  const tocLines = blocks.flatMap((blk) => [...blk, ""]);
  return [...lines.slice(0, firstH2), ...tocLines, ...lines.slice(firstH2)];
}

export function buildShowcaseMarkdown(lang = currentLanguage(), settings) {
  const noteLink = showcasePath(lang, settings).replace(/\.md$/i, "");
  if (lang === "en") {
    return withShowcaseToc([
      "# Agent Deck — What's New & Interactive Guide",
      "",
      "> [!info] How to use Agent Deck?",
      "> The simplest way is to **do nothing at all**: just keep Obsidian open and work with your favorite AI tools as usual. Come back after a while, and Agent Deck will have recorded what you worked on.",
      "> - **Minimum recording duration**: By default, only conversations with **at least 1 minute** of active time are automatically written to your daily note (archived sessions are always recorded regardless of length). You can adjust or set this to `0` in **Settings → Recording → More settings → Minimum session duration (minutes)**.",
      "",
      "## 1. What's New",
      "",
      "### Cross-Note Project Task Board (6 Views, Attention Ruler & Synced Charcoal Sidebar)",
      "See a project's past, active, and upcoming tasks in one unified **Project Task Board** — pulling together top-level project notes, nested review logs, daily journals, and external AI sessions without duplicating mirrored items or creating a separate database.",
      "- **6 main views, reorderable columns, 3-level density dock & synced charcoal sidebar**: Switch across **Decisions**, **In Progress**, **Dispatch**, **Agents**, **Board**, and **All** (plus **Time Estimates** in `…`), drag Kanban/All column headers to reorder and persist your layout, add tasks inline with sticky `+ TODO` (bind / create project note / today's journal), switch **Brief / Details / Technical** (`1/2/3`) in the bottom-left magnifying-glass dock, and automatically lock the right sidebar to the active project in low-noise charcoal.",
      `  - ![Cross-note Project Task Board alongside the synced single-project charcoal sidebar|640](${IMG_CDN_BASE}/project-task-board-overview.webp)`,
      "- **The colored bars at the top are the \"Attention Ruler\" & Pin Dock**: Above both the sidebar **Projects** tab and the board, this status-colored strip shares the exact semantic palette of your note keywords (In Progress, Waiting Approval, Paused, Done, Failed), with bar height showing urgency and right-edge shingles showing multi-turn depth. Aligned 1:1 with Kanban/All columns, hover previews clamp cleanly, clicks jump flush-top to the card (or pin up to 5 items to the **Pin Dock**), and the duplicate sidebar ruler auto-hides while the board is open.",
      `  - ![Attention Ruler guide: semantic colors, shingle depth, 1:1 column alignment, hover preview, and Pin Dock|620](${IMG_CDN_BASE}/attention-ruler-guide.webp)`,
      "- **Time-Axis mode & 4-layer filtering**: Switch the ruler between **Order** and **Time Axis** (`7d / 30d / 90d / All`) to plot real dates proportionally with weekend bands and month ticks. Independently toggle **Tasks / Sessions / `/btw` / Memories**, while undated items stay honestly grouped inside the right-hand **Undated** chip.",
      `  - ![Attention Ruler Time-Axis mode with 7d/30d/90d/All range, 4 layer toggles, and Undated drawer chip|620](${IMG_CDN_BASE}/attention-ruler-time-axis.webp)`,
      "- **Dual-mode live search projection & stepping**: Type a keyword in either **Time Axis** or **Order** mode to highlight matching bars in place and dim non-matches. Amber dots mark hits, and `i / N matches < >` steps straight to each matching card, `/btw` side question, or memory item.",
      `  - ![Dual-mode live search projection in Time-Axis and Order modes with match stepping|620](${IMG_CDN_BASE}/attention-ruler-search-projection.webp)`,
      "- **Single-card Focus Review (Step Ruler × Grill-me / Articulate)**: Drill into any card in a clean split-pane workspace with a clickable top **Step Ruler** (`#1–#N` + `All / Questions / Q&A` filters and newest-first / oldest-first order), inline **Subtasks**, and one-click **Grill-me** or **Articulate** prompts right from the header.",
      `  - ![Single-card split-pane Focus Review with step ruler, subtasks, Grill-me, and Articulate|620](${IMG_CDN_BASE}/project-board-focus-review.webp)`,
      "- **Two-way Project Rules (`AGENTS.md` / `CLAUDE.md`) sync & 4-source references**: View and edit your local repo's `AGENTS.md` / `CLAUDE.md` in structured **Goals / Non-Goals** or raw Markdown mode with external-edit conflict protection, and attach **4 reference types** (Vault note / local file / Vault folder / local folder) for instant access.",
      `  - ![Two-way Project Rules editor for AGENTS.md and CLAUDE.md with 4 reference source types|460](${IMG_CDN_BASE}/project-board-rules-sync.webp)`,
      "- **Markdown cards & right-click safe-triangle menus**: Cards render Markdown and Logseq status icons cleanly while keeping status pills separate from session actions; right-click any card for grouped status switching, priority, time estimate (`~30m`), title editing, importance, multi-select batch dispatch, pinning, **Focus Review**, **View session transcript**, **Grill-me**, and **Articulate**.",
      `  - ![Task card right-click safe-triangle menu with grouped status submenu and session actions|440](${IMG_CDN_BASE}/project-board-context-menu.webp)`,
      "- **Keep the top-level project page clean**: Mark any project note with `type: project` (or register a project folder). New installs keep daily auto-mirroring **off by default** so top-level project notes stay lightweight, while AI reads sub-notes on demand through entry maps. Click **New log note** in the toolbar to create a dated review file inside `log-folder` and append it cleanly under `## Log Index`, or jump via the clickable **Project logs** strip.",
      `  - ![Project board header New log note action, Project logs strip, and lightweight type: project note|620](${IMG_CDN_BASE}/project-board-lightweight-logs.webp)`,
      "- **Track daily journals and Vault notes together**: Alongside `type: project` notes and sub-notes in an exclusive folder or `log-folder`, tasks in past, today's, or future daily journals and any Vault note roll into the same board via `[[Project]]` wikilinks, `project:` / `project-folder:` properties, mirror embeds (deduplicated), or bound workspaces; filter by **All sources** or toggle **Include external sessions** anytime.",
      `  - ![Cross-note source filter, Include external sessions toggle, and cards aggregated from logs, journals, and sessions|620](${IMG_CDN_BASE}/project-board-multi-source.webp)`,
      "- **Try it now**: Switch the sidebar to **Projects** to see sessions grouped by project, then click the highlighted button in the screenshot below to open that project's task board (also available from inline boards and the Command Palette).",
      `  - ![Highlighted button in the sidebar Projects tab that opens this project's task board|400](${IMG_CDN_BASE}/sidebar-project-task-board.webp)`,
      "",
      "### Local Project Folders, Project Note Symlinks, Journal Grouping & `/btw` Archive",
      "- **Sidebar Projects tab & daily-note folder discovery**: Switch the sidebar top bar to **Projects** (defaulting independently to the latest **7 days**) to automatically sync project folders you added in local AI clients (**Codex / Antigravity / DeepSeek Harness / OpenCode / T3 Code / Cursor** — excluding temporary test dirs and stray folders, which stay under Standalone Sessions), manually added folders (kept visible even with `0` recent sessions), and one-click `+ <Project>` additions from daily journal headers (**Project folders not yet added**, without editing note text). Pin folders, assign `A/B/C` priorities, drag to reorder, add remarks, hide/restore rows (including removing individual sessions cleanly via `×` or right-click), sync attribution when Codex Desktop threads move between projects, and collapse sections or expand top-10 projects / top-5 models in the Review Dashboard.",
      "- **Link project notes & reversible Codex / DeepSeek Harness symlinks**: Click a project row's note icon to link any Vault Markdown note for one-click access. For local projects, automatic loading is checked by default on confirmation—creating an `AGENTS.local.md` symlink and adding a reversible reading prompt to `AGENTS.md` (DeepSeek Harness loads it into project instructions; Codex reads it on demand; link trusted notes only, keep the symlink out of Git, and toggle off anytime via **More project actions → Project note symlink…**).",
      "- **Journal sort & Group by project, live continuation progress, inline replies & `/btw`**: Use the daily journal header bar (Editing & Reading views) or sidebar Overview to change **Journal sort order** and toggle **Group by project**; today's cross-day continuation refs show live read-only round, state, step, and token progress. Settled multi-turn records fold inline with one-click **Reply**, **Follow up**, or **Reply Inbox**, while `/btw` side questions stay isolated from main task lists inside a collapsible conversation drawer.",
      "- **Recent platform & speed upgrades (v1.28.0–v1.29.0)**: Multi-device Obsidian Sync isolation via local `state.sqlite` v2 and per-device usage shards; behavior-driven adaptive sidebar onboarding; and 8-way bounded cold scanning that brings large-vault board opens down from minutes to under 3 seconds.",
      "",
      "### Cross-Agent Task Relay & Selective Memory Publishing",
      "",
      "- **Hand off unfinished work across any AI client**: Right-click any task block (or use a Fractal Board card menu) to choose **Insert handoff record (auto-prefill)** or **Copy handoff pack (paste to any client)**. Linked Git worktrees stay bound across handoffs (`branch @sha (worktree)`), dirty deliverables are verified against the workspace, and external/MCP agents can read `include_handoff=true` or propose updates safely (`task_checkpoint`) without touching user notes.",
      "- **Publish selected memories for external tools**: Toggle `Shared` (`scope: shared`) in **single-entry review** or via Command Palette (cards in **Memory Board** display a `Shared` badge), or batch-share verified entries by project, with automatic portable link rewriting, privacy redaction (`_published.md` diff-based revoke), one-click/auto republish, and controls tucked cleanly under **Settings → Dreaming → More settings**, plus `--scope shared` CLI / read-only MCP access.",
      "",
      `![Cross-agent task handoff menu and auto-prefilled subtree](${IMG_CDN_BASE}/task-handoff-relay.webp)`,
      "",
      "### Track AI Sessions on Remote SSH Servers (8 CLIs, Read-Only)",
      "Run coding agents on remote Linux or cloud machines and review them right alongside your local work. **SSH Remote Servers** reuses your local `~/.ssh/config` and `ssh-agent` for passwordless incremental sync across **8 CLIs** (**Claude Code**, **Codex**, **OpenCode**, **Antigravity**, **Gemini CLI**, **Hermes**, **Kimi CLI**, and **DeepSeek Harness / DSH**), using WAL-safe snapshots for SQLite stores and backoff when a host is offline. Sidebar **Now / Recent** and the **Collaboration Review Dashboard** now let you filter by host, while remote projects stay neatly separated as `<Host>:<Project>`. You can also open and archive full **Antigravity** conversation transcripts (both local and remote) right inside the viewer.",
      "",
      "- **Try it now**: Open **Settings → Recording → Sources & scanning → SSH Remote Servers**, add a host from `~/.ssh/config`, test the connection, and switch hosts using the filter bar in the sidebar or Dashboard.",
      "",
      "### Stronger Custom Tracking for Internal, Forked & Pi-Family AI Clients",
      "**Custom Tracking Sources** now works smoothly out of the box across far more enterprise-modified and community AI clients. Clicking **Scan & Discover** searches deeper across hidden home folders, system app directories, and `~/.config` / `~/.local/share` (up to 8 levels deep), recognizing **Pi / OpenClaw-style nested logs** (including **Pi**, **Multica**, **AutoClaw**, and **Hanako**) alongside **WorkBuddy AI**, deeply nested **Claude Desktop / Cowork forks** (such as **Claude-3p**), and **DeepSeek CLI**. It splits multi-session JSONL files cleanly, reads `.jsonl.zst` compressed logs, ignores Agent Deck's own export noise, re-scans immediately after you add, edit, or delete a source, opens readable in-app conversation previews (without broken \"Open in client\" buttons), keeps menu bar icons stable, and gives clear file and history-window diagnostics.",
      "",
      "- **Try it now**: Open **Settings → Recording → Sources & scanning → Custom Tracking Sources** and click **Scan & Discover** to add discovered tools in one click (click `☆` on a card to star it as Primary if its logs are older than 14 days).",
      "",
      "### Daily, Weekly & Monthly Work Logs + Auto-Log Project Links",
      "Your work summaries now adapt to how you review progress: under **More → Work log** in the journal bar, switch cleanly between **Daily**, **Weekly**, and **Monthly** reports. Agent Deck gathers all recorded rounds for each task and turns them into a flowing, readable short article without hidden markers, saved in the work-log folder under `Agent Deck` and named to match your daily note style (such as `2026_12_06.md`, `2026_W49.md`, or `2026_12.md`, or your enabled Periodic Notes weekly/monthly format). You can backfill past dates, weeks, or months, keep your handwritten notes section at the bottom intact across regenerations, and customize the summary instruction anytime in **Settings → Recording → Work log**. Want project names in auto-logged titles to become clickable links? Turn on **Wrap project prefix in `[[Wiki]]` link** in **Settings → Recording → Record formatting rules** (or inside **More → Wrap auto-log projects in `[[Wiki]]`**) so new entries write as `` `[[Project]] -> Task name` `` — and use the same modal to backfill today's note, the latest 7/30 notes, all past journals, or hand-picked notes (skipping private/excluded notes and names with unsupported link characters). Hiding or disabling an assistant in the sidebar **Agents** panel also removes it from the 14-day chart legend while keeping its recorded hours intact, with unified spacing below the top journal bar.",
      "",
      "- **Try it now**: Open **More → Work log** in the journal bar to generate a daily, weekly, or monthly report, or click **More → Wrap auto-log projects in `[[Wiki]]`** to toggle links and backfill past journals.",
      "",
      "### Task Priorities, Lowercase Keywords, Obsidian Tasks Compatibility, Staged Queue & Scheduled Tasks",
      "Compatible with the **Obsidian Tasks** plugin: Agent Deck reads custom status symbols directly from your Obsidian Tasks settings (such as `[/]` or `[i]`), lets you attach AI session logs under existing Tasks items, and marks them complete cleanly while preserving due/scheduled dates (`📅`), recurrence rules (`🔁`), and your block IDs.",
      "",
      "Mark task importance with `[#A]` / `[#B]` / `[#C]` (or shorthand `A` / `B` / `C`), write inline progress (`50%`) or lowercase keywords (`todo` / `doing` / `done`), drag checkbox or numbered items onto sidebar AI cards, or select rows with `⌘⌥↓` / `Ctrl+Alt+↓` to group them cleanly:",
      "",
      "- TODO [#A] High priority: review release blockers before noon",
      "- DOING [#B] Medium priority: polish changelog highlights 50%",
      "- TODO [#C] Low priority: tidy optional reference links",
      "- todo Practice lowercase keyword: verify reading view highlight",
      "- [ ] Practice checkbox item (drag onto a sidebar AI card to delegate)",
      "- [ ] Practice Obsidian Tasks syntax: keeps custom statuses, dates & recurrence 📅 2026-12-10 🔁 every week",
      "1. Practice numbered item A (select lines 1 and 2, then press `⌘⌥↓` / `Ctrl+Alt+↓` to group)",
      "2. Practice numbered item B (nested safely under a new parent bullet)",
      "- todo4AI Practice staged task: check the sidebar Staged strip above without sending",
      "",
      "Turn on **Settings → Delegation → Multi-tasking & terminal → Schedule journal tasks** to run tasks automatically at a set time. Because scheduled dispatch only scans daily notes, the live example lines below are safe to inspect and copy into a target daily note (missed minutes flip to `PAUSED` with an `⏰` note):",
      "",
      "- TODO 09:00 @codex Verify yesterday's metrics",
      "- TODO [#A] 09:30 @claude Summarize morning standup priorities",
      "- TODO A 14:00 @codex",
      "  - Check the latest notes in `[[Project Architecture]]` and list open risks",
      "",
      "### Personal Memory Reimagined: Visual Knowledge Graph, Easy Review & On-Demand AI Lookup",
      "Your saved preferences, project lessons, and recurring workflows now turn into concise, readable cards connected cleanly in Obsidian's **Graph View** across topics, projects, and source notes — with one-click graph color presets, conflict spotting, table browsing, and automatic archiving for outdated entries. In the **Memory Board**, filter by status or batch-confirm personal journal logs, or run item-by-item review to confirm, reject, and resolve conflicts in place; delegating also matches multi-keyword lessons more accurately and external AI assistants can look up relevant memories on demand or propose new learnings for review. (If you are still on single-file mode, click **Migrate to one-file-per-memory store (recommended)** first.)",
      "",
      `![Memory Graph: clustered overview of long-term preferences, lessons, and projects](${IMG_CDN_BASE}/memory-graph-overview.webp)`,
      "",
      `![Memory Graph: inspect node details, confidence, and source notes](${IMG_CDN_BASE}/memory-graph-detail.webp)`,
      "",
      "- **Try it now**: Open **Settings → Dreaming → Memory Workspace** (click **Open Memory Board**, expand **Graph & Store Maintenance** for graph presets, or click **Review one by one**), or run `Memory: open the memory board (columns by state, drag to change)` from the Command Palette.",
      "",
      "### Pick Any Workspace Folder & Drag Any Task Straight to an AI",
      "Freely choose a project folder, browse folders directly, or switch back to **Vault root (no project)** when delegating or launching work from the Project Workbench — with recent folders remembered automatically, smoother Windows folder and terminal handoffs, and automatic workspace display & missing-folder recovery when continuing a conversation. You can also drag bullet, numbered, or checkbox list items directly onto sidebar AI cards to delegate or onto session cards to bind, use lowercase keywords (`todo` / `doing` / `done`), and view clean read-only boards and four-view AI records in Reading View.",
      "",
      `![Interactive boards and drag-to-delegate sidebar](${IMG_CDN_BASE}/fractal-board-and-sidebar.en.webp)`,
      "",
      "- **Try it now**: Pick or browse a workspace folder when delegating, or drag any list item onto a sidebar AI card.",
      "",
      "### Expanded to 22 AI Assistants, 11 Terminals & Cleaner Daily Logs",
      "Now supports **ChatCut** (read-only desktop tracking with real token counts from its local logs — star it with `☆` in the sidebar as a primary agent to include prior-day sessions), **Trae**, **Orca**, **TeleAgent**, **Cindy**, **Kimi Code**, **DoubaoWork**, and **Gemini CLI** alongside existing tools — with background delegation extended to Cursor, Kimi Code, Gemini CLI, and Trae when their CLI is installed (falling back to desktop handoff otherwise), plus automatic deduplication when one client launches another. Terminal handoff now supports **11 terminals** (adding Ghostty, WezTerm, Kitty, Alacritty, cmux, and tmux), while daily logs feature crisp round badges, assistant icons, collapsible subagent summaries, and automatic tracking recovery when you unarchive or resume past sessions.",
      "",
      `![Supported AI assistants in Agent Deck](${IMG_CDN_BASE}/agents.webp)`,
      "",
      "- **Try it now**: Click **Re-detect Harnesses** under **Settings → Recording** (or **Delegation**), and choose **Primary terminal** under **Settings → Delegation → Shared terminal & other Agents**.",
      "",
      "---",
      "",
      "> [!tip] Try It Yourself — Safe Interactive Sandbox Below",
      `> Everything below is a local practice note. Feel free to drag cards, switch views, or zoom into sub-groups — nothing here touches your real AI sessions, daily notes, or stats. Reopen anytime from the Command Palette (\`Open ${SHOWCASE_VERSION} feature showcase note\`).`,
      "",
      "## 2. Try the In-Place Board (Drag, Group & Zoom)",
      "",
      `![Switch any outline into an interactive board right inside your note](${IMG_CDN_BASE}/fractal-board-and-sidebar.en.webp)`,
      "",
      `- TODO Product Launch Checklist (try switching By status / By group · Team / Plan · Outline) ^${SHOWCASE_BOARD_KEY}`,
      "  - DOING Phase 1: Research & Outline ^ad-demo-p1",
      "    - DONE Collect user feedback and top feature requests @codex",
      "      - 💬 Round 1: Summarized the top 5 requests and grouped them by priority.",
      "    - DOING [#A] Draft the announcement post and key visuals 50% @claude",
      "      - 💬 Round 1: First draft ready with clear before-and-after examples.",
      "    - DELEGATED Review linked design notes for consistency @opencode",
      "      - 📋 Checking tone and terminology across all linked pages.",
      "  - TODO Phase 2: Polish & Publish ^ad-demo-p2",
      "    - NEEDOK Confirm whether to send the newsletter on Tuesday morning @claude",
      "      - ❓ Should we schedule the newsletter for Tuesday 9:00 AM or wait until Thursday?",
      "    - TOREVIEW Final proofread of the bilingual landing page @codex",
      "      - 💬 Round 1: Spelling and links verified; ready for your final glance.",
      "  - TODO [#B] Prepare demo screenshots for social posts @qoder",
      `  - ![[${noteLink}#^${SHOWCASE_MIRROR_SOURCE_KEY}]]`,
      "",
      "## 3. Try Four Views for the Same AI Record",
      "",
      `![Switch between Outline, Table, Cards, and Timeline with one click](${IMG_CDN_BASE}/ai-record-views.en.webp)`,
      "",
      "Click the view switcher on any line below to compare **Outline / Table / Cards / Timeline** (also previewable in Reading View), toggle `⋯ More N` / `› Collapse N` to fold or expand rounds, right-click any round to **Pin as key record** or re-delegate it, drag row handles onto a parent bullet, or select rows and press `⌘⌥↓` / `Ctrl+Alt+↓` to group them:",
      "",
      `- DOING 🤖 Practice Record · Table View ^${SHOWCASE_RECORD_KEYS.table}`,
      "  - ❓ Round 1: Summarize this week's project milestones and highlight any blockers.",
      "  - 📋 Reviewed weekly notes and active project tasks.",
      "  - 💬 Round 1: 4 milestones completed on schedule; 1 design review waiting for feedback.",
      "  - ❓ Round 2: Turn the summary into a 3-bullet update for Monday standup.",
      "  - 💬 Round 2: Ready-to-share 3-bullet standup summary drafted.",
      "  - ⏱ Simulated 12m (practice item — excluded from real stats)",
      "",
      `- DONE 🤖 Practice Record · Cards View ^${SHOWCASE_RECORD_KEYS.cards}`,
      "  - ❓ Round 1: Compare three hotel options near the conference venue.",
      "  - 📋 Checked walking distance, quietness, and cancellation policy.",
      "  - 💬 Round 1: Ranked all three options with pros, cons, and total cost.",
      "  - ❓ Round 2: Draft a quick booking checklist before confirming.",
      "  - 💬 Round 2: Added invoice, check-in time, and transit notes.",
      "  - ⏱ Simulated 9m (practice item — excluded from real stats)",
      "",
      `- DOING 🤖 Practice Record · Timeline View ^${SHOWCASE_RECORD_KEYS.timeline}`,
      "  - ❓ Round 1: Outline a 10-minute lightning talk on note-taking with AI.",
      "  - 📋 Structured into Hook, Live Demo, and 3 Practical Takeaways.",
      "  - 💬 Round 1: Slide-by-slide outline ready with timing notes.",
      "  - ❓ Round 2: Trim the middle section so the live demo gets 4 full minutes.",
      "  - 💬 Round 2: Tightened intro to 90 seconds and expanded the live demo beats.",
      "  - ⏱ Simulated 15m (practice item — excluded from real stats)",
      "",
      `- DONE 🤖 Practice Record · Outline View ^${SHOWCASE_RECORD_KEYS.outline}`,
      "  - ❓ Round 1: Keep everything as plain, readable Markdown.",
      "  - 💬 Round 1: Even with every plugin turned off, your notes stay clean and complete.",
      "  - ⏱ Simulated 6m (practice item — excluded from real stats)",
      "",
      "> [!example] Auto-log project links & work log file previews",
      "> - Before linking: `` `- DONE 🤖 **product-launch -> Summarize user feedback**` ``",
      "> - With project link enabled: `` `- DONE 🤖 **[[product-launch]] -> Summarize user feedback**` ``",
      "> - Work log filenames aligned to your daily note format: `2026_12_06.md` (Daily) · `2026_W49.md` (Weekly) · `2026_12.md` (Monthly)",
      "",
      "## 4. Linked Mirror Task (Synced with the Board Above)",
      "",
      `- DOING Finalize visual theme for dark and light mode ^${SHOWCASE_MIRROR_SOURCE_KEY}`,
      "  - This task is mirrored inside the board above. Change `DOING` to `DONE` here and watch the mirrored card update automatically.",
      "",
      "## 5. Notes, Reusable Skills & Personal Memory",
      "",
      `![Browse and edit your personal Memory Base just like a spreadsheet](${IMG_CDN_BASE}/memory-base.webp)`,
      "",
      "- TODO Polish `[[Project Architecture]]` using `[[skills/example-skill]]` with `[[task-plan]]` (practice line — no need to send)",
      "  - **Link any note as background**: Mentioning a linked note automatically shares its context with your AI — no copy-pasting needed.",
      "  - **Attach reusable workflows**: Keep your favorite prompts or guides as skill notes and link them whenever you need that workflow.",
      "  - **Personal Memory Base**: Import existing notes or let Agent Deck distill long-term preferences and lessons into editable Markdown cards you can review anytime.",
      "  - **Preview before sending**: Generate a draft first if you want to inspect or edit what gets sent, and reply to AI questions right inside your note.",
      "  - ❓ Round 1 (demo): Should we keep the introduction short and visual?",
      "  - ✍️ Answer: Yes — lead with visuals and plain language, and save details for later.",
      "  - 💬 Round 1: Updated the intro to be short, visual, and easy to scan.",
      "",
      "---",
      "",
      "## 6. Advanced: Staged Multi-AI Workbench (Auto Breakdown, Batch Handoff & Recovery)",
      "",
      "Turn large goals into staged batches (**Batch 1 / 2 / 3**) across multiple AI assistants. When one batch wraps up, its findings pass straight into the next batch and end with a steward summary. The workbench flags overlapping file edits with one-click staggering, skips unavailable or rate-limited tools automatically, and keeps queued batches intact if a step pauses with a question or fails so you can answer, swap assistants, retry failed items, or skip ahead without starting over.",
      "",
      `![Project Workbench: staged multi-AI collaboration](${IMG_CDN_BASE}/project-workbench.en.webp)`,
      "",
      "- TODO Practice goal for Project Workbench: prepare a 3-part product launch plan across docs, tests, and visuals (right-click -> Plan & assign team in Project Workbench)",
      "",
      "- **Try it now**: Click the **Project Workbench** icon at the top of the Agent Deck sidebar, right-click the practice line above and pick **Plan & assign team in Project Workbench**, or run `Open Project Workbench: team setup & concurrent dispatch` from the Command Palette.",
      "",
      "---",
      "",
      "## 7. Community & User Groups (Discord · Douyin · Xiaohongshu)",
      "",
      "- **Discord** (permanent invite; never expires, unlimited uses): https://discord.gg/hVPpAnChv7",
      "- **Douyin group** (Chinese-speaking community): https://v.douyin.com/group/730667959339",
      "- **Xiaohongshu group** (Chinese-speaking community): copy the invite block from [README · Community](https://github.com/MatsuriMW/obsidian-agent-deck#community) and open the Xiaohongshu app (valid until December 17).",
      "- **GitHub**: ask questions or report issues in [GitHub Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) and [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues).",
      "",
    ], lang).join("\n");
  }

  if (lang === "zh-TW") {
    return withShowcaseToc([
      "# Agent Deck · 新功能速覽與互動指南",
      "",
      "> [!info] 如何使用 Agent Deck？",
      "> 最簡單的方案就是**什麼也不做**：開著 Obsidian，然後用你最常用的 AI 去工作就可以了，過一會來看，這裡會自動記錄下你做過的事。",
      "> - **最短記錄時長**：目前預設只有**累計活躍超過 1 分鐘**的對話才會被自動記進日記（已歸檔的會話無論多短都會記錄）；可以在「設定 → 記錄 → 更多設定 → 最短記錄時長（分鐘）」裡隨時調低或改為 `0`。",
      "",
      "## 1. 本期新功能（What's New）",
      "",
      "### 跨筆記專案任務看板（6 主視圖 × 注意力刻度尺 × 側欄單專案聯動）",
      "在統一的 **專案任務看板** 中一次看全專案過去、現在與未來的全部任務——自動彙總頂層專案筆記、子梳理日誌、每日日記與外部會話，同一任務透過雙鏈鏡像歸並到原文且不寫出重複副本。",
      "- **6 主視圖、可拖曳欄序、3 檔密度浮窗與右側欄單專案聯動**：支援 **待決策 / 進行中 / 待派發 / 智能體 / 看板 / 全部** 6 大視圖（並在 `…` 選單提供 **預估時間**，「看板 / 全部」支援拖曳欄標題並持久化順序）；頂欄吸頂輸入條支援快速新增 TODO（未綁定專案筆記時提供綁定已有 / 新建筆記 / 寫入今日日記三選一）；左下角放大鏡提供 **簡潔 / 詳情 / 技術** 3 檔密度浮窗（`1/2/3` 快捷鍵），開啟看板時右側欄自動鎖定僅展示當前專案。",
      `  - ![跨筆記專案任務看板與右側欄「專案」單專案炭黑聯動檢視|640](${IMG_CDN_BASE}/project-task-board-overview.webp)`,
      "- **頂部這排彩色色塊叫做「注意力刻度尺」與 Pin 快捷槽**：在側欄「專案」和看板上方，這排色塊與筆記關鍵字（進行中、待審批確認、暫停、已完成、失敗）完全同源，柱體高度代表注意力量級、右側疊瓦代表多輪互動深度；與「看板 / 全部」欄序 1:1 映射，懸停防裁切預覽、點擊瞬時頂格定位（最多置頂 5 項至 **Pin 快捷槽**），開啟看板時側欄自動隱藏重複刻度尺。",
      `  - ![注意力刻度尺語義色、疊瓦深度、1:1 欄序同步、懸停預覽與 Pin 快捷槽說明|620](${IMG_CDN_BASE}/attention-ruler-guide.webp)`,
      "- **等距時間軸模式與 4 層獨立篩選**：在刻度尺左上角切換 **列序 / 時間軸**（`7d / 30d / 90d / 全部`），依真實日期等距鋪陳並標出週末淡灰帶與月界線；獨立開關 **任務 / 會話 / `/btw` / 記憶** 四層投影，無可靠日期的項目誠實收進右側 **未標日期** 膠囊抽屜。",
      `  - ![注意力刻度尺等距時間軸模式：7d/30d/90d/全部視窗、4 層開關與未標日期膠囊|620](${IMG_CDN_BASE}/attention-ruler-time-axis.webp)`,
      "- **雙模式即時搜尋投影與步進定位**：在 **時間軸** 與 **列序** 任一模式下輸入關鍵字，立即高亮命中條塊並柔和壓暗未命中項，琥珀圓點標記命中，透過 `i / N 命中 < >` 逐步跳轉並同步定位 `/btw` 與記憶命中。",
      `  - ![注意力刻度尺雙模式即時搜尋投影與步進定位|620](${IMG_CDN_BASE}/attention-ruler-search-projection.webp)`,
      "- **單卡下鑽專注批閱（步驟標尺 × Grill-me / AI 拓展）**：雙擊或從卡片選單進入分欄批閱檢視，頂部步驟標尺（`#1–#N` + `全部步驟 / ? 提問 / 問答` 篩選與新舊排序）聯動右側時間線，左側支援子任務下鑽，右上角可一鍵觸發 **Grill-me** 追問澄清或 **AI 拓展**。",
      `  - ![單卡下鑽專注批閱分欄：步驟標尺、子任務下鑽與 Grill-me / AI 拓展|620](${IMG_CDN_BASE}/project-board-focus-review.webp)`,
      "- **專案規則（`AGENTS.md` / `CLAUDE.md`）雙向即時同步與 4 類參考資料**：直接無損讀寫本機專案的 `AGENTS.md` / `CLAUDE.md`（支援結構化 Goals / Non-Goals 與原文雙模式及外部修改衝突保護），並可關聯 **庫內筆記 / 本機檔案 / 庫內資料夾 / 本機資料夾** 4 類參考資料。",
      `  - ![專案規則雙向同步視窗：AGENTS.md / CLAUDE.md 結構化與原文雙模式及 4 類參考資料|460](${IMG_CDN_BASE}/project-board-rules-sync.webp)`,
      "- **Markdown 卡片與右鍵安全三角選單**：卡片內分離任務狀態與即時 AI 狀態膠囊；右鍵選單遵循安全三角原則，收攏二級分組狀態選單、優先順序 / 預估時間 `~30m` / 編輯標題 / 重要度、多選批次派發、置頂、單卡聚焦、**檢視會話記錄**、**Grill-me** 與 **AI 拓展**。",
      `  - ![卡片右鍵安全三角選單：二級狀態子選單、檢視會話記錄與追問擴展入口|440](${IMG_CDN_BASE}/project-board-context-menu.webp)`,
      "- **讓頂層專案筆記保持輕量乾淨**：在任一專案筆記屬性加入 `type: project`（或登記專案資料夾）即可納入看板；「外部會話自動掛鏡像到同名專案筆記」預設關閉，頂層檔案不再按天堆肥，AI 依入口地圖按需讀取子日誌；點頂欄「**梳理日誌**」可在 `log-folder` 建立日期梳理筆記並冪等追加至 `## 日誌索引`，也能透過頂部 **專案日誌** 膠囊條一鍵打開。",
      `  - ![頂欄新建梳理日誌、專案日誌膠囊條與輕量級 type: project 專案筆記結構|620](${IMG_CDN_BASE}/project-board-lightweight-logs.webp)`,
      "- **把每日日記與庫內筆記一起納入專案追蹤**：除頂層 `type: project` 筆記與獨佔目錄 / `log-folder` 下的子梳理日誌外，過去、當日與未來每日日記或庫內任意筆記只要帶 `[[專案]]` 雙鏈、`project:` / `project-folder:` 屬性、鏡像嵌入（自動去重）或已綁定工作目錄，都會歸併進同一看板；支援透過 **全部來源** 下拉與 **含外部會話** 開關隨時篩選。",
      `  - ![跨筆記來源篩選、含外部會話開關，以及梳理日誌、每日日記與外部會話同屏彙總|620](${IMG_CDN_BASE}/project-board-multi-source.webp)`,
      "- **立即試試**：切到側欄「**專案**」，按專案查看彙總後的會話，點專案列**下圖**中紅框的按鈕就能開啟該專案的任務看板（分形看板與指令面板也有入口）。",
      `  - ![側欄「專案」聚合頁，紅框標出開啟該專案任務看板的按鈕|400](${IMG_CDN_BASE}/sidebar-project-task-board.webp)`,
      "",
      "### 本地專案資料夾、專案筆記軟連結、日記分組與 `/btw` 旁問歸檔",
      "- **側欄「專案」頁管理本地資料夾與日記一鍵加入**：頂部切至「**專案**」（預設獨立展示 **最近 7 天**）會自動同步你在各 AI 用戶端（**Codex / Antigravity / DeepSeek Harness / OpenCode / T3 Code / Cursor**）中已加入的專案資料夾（自動過濾臨時測試目錄，未登記雜散目錄歸入「獨立會話」），支援手動 **新增專案資料夾**（近期 `0` 會話也常駐）以及每日日記頂部一鍵加入的 **尚未新增的專案資料夾**（`+ 專案名`，不改動日記正文）；支援 **置頂專案**、`A/B/C` 優先順序、同組拖曳排序、備註、單條會話 `×`/右鍵「從側邊欄移除」及隱藏還原，Codex 桌面端移動專案後也會自動同步歸屬；協作回顧 Dashboard 各區塊支援折疊，專案前 10 / 模型前 5 可一鍵展開全部。",
      "- **綁定專案筆記與 Codex / DeepSeek Harness 可逆軟連結**：點專案列筆記圖示可綁定庫內任意 Markdown 筆記一鍵開啟；本地專案確認時預設勾選自動注入，會在專案根目錄建立 `AGENTS.local.md` 軟連結並向 `AGENTS.md` 追加可撤銷讀取提示（DeepSeek Harness 載入規則上下文，Codex 依提示讀取；僅選可信筆記且勿提交到 Git，換綁或改為私密前透過「**更多專案操作 → 專案筆記軟連結…**」一鍵解除）。",
      "- **日誌排序與按專案分組、跨天續聊進度、行內追問與 `/btw`**：每日日記頂部（編輯與閱讀檢視皆支援）與側欄總覽可切換 **日誌排序** 並開關 **按專案分組**；今日日記的跨天續聊引用（`- 📎 續聊`）唯讀顯示目前輪次、狀態、步驟與 Token 即時進度；多輪背景記錄與已結算問答預設折疊，未答 `❓` 與已結束任務可一鍵行內「**回覆**」「**繼續追問**」或進回覆信箱處理；`/btw` 旁問隔離於主任務外並在對話彈窗以可折疊抽屜回看。",
      "- **近期體驗與效能升級（v1.28.0–v1.29.0）**：本機 `state.sqlite` v2 與單寫裝置分片實現多裝置 Obsidian Sync 隔離；行為驅動自適應側欄引導；大庫冷掃 8 路併發最佳化至 3 秒內開啟。",
      "",
      "### 跨 Agent 任務接力與按條共享記憶發布",
      "",
      "- **換 Agent 接力繼續未完成工作**：在任意任務塊右鍵（或分形看板卡片選單）可選 **插入交接記錄（自動預填）** 與 **複製交接包（貼上到任意用戶端）**；跨棒重派保留 linked git worktree 目錄、檢驗實物產出與未提交改動，外部／MCP 用戶端可透過 `vault_read(include_handoff=true)` 讀入交接，或用 `task_checkpoint` 唯追加提交檢查點。",
      "- **按條／依專案發布可攜式共享記憶**：在 **逐條審閱** 或指令面板切換單條「共享」（`scope: shared`，記憶看板卡片同步顯示「已共享」徽章），或依專案批次共享已確認條目；支援自動可攜式連結重寫、私密脫敏匯出與 `_published.md` 差集一鍵撤回（發布與設定收斂於 **設定 → Dreaming → 與其他 Agent 共享記憶 → 更多設定**，支援修改後自動／一鍵重發布及 `--scope shared` 唯讀 CLI／MCP）。",
      "",
      `![跨 Agent 任務交接右鍵選單與自動預填交接子樹](${IMG_CDN_BASE}/task-handoff-relay.webp)`,
      "",
      "### 支援 SSH 遠端伺服器追蹤：8 款 CLI 增量同步與按主機篩選",
      "在遠端 Linux 或雲端主機上跑 AI 寫程式，也能與本機記錄統一收攏檢視。**SSH 遠端伺服器**直接複用本機 `~/.ssh/config` 與 `ssh-agent` 進行免密增量同步，涵蓋 **8 款 CLI**（**Claude Code**、**Codex**、**OpenCode**、**Antigravity**、**Gemini CLI**、**Hermes**、**Kimi CLI** 與 **DeepSeek Harness / DSH**），資料庫型日誌會以安全快照讀取，離線時自動退避。側欄「**現在 / 最近**」與「**協作回顧 Dashboard**」新增按主機篩選，遠端專案自動區分為 `<主機名>:<專案名>` 並支援彈窗唯讀回放；同時補齊了本機與遠端 **Antigravity** 對話彈窗的正文回放與歸檔。",
      "",
      "- **立即試試**：打開「**設定 → 記錄 → 來源與掃描 → SSH 遠端伺服器**」從 `~/.ssh/config` 挑選主機並測試連線，接著在側欄或 Dashboard 頂部切換按主機篩選。",
      "",
      "### 自訂追蹤源全面強化：覆蓋 Pi 生態與更多企業魔改客戶端",
      "「**自訂追蹤源**」現已打通更多企業魔改與社群衍生客戶端：點擊「**掃描發現**」會更深入檢查家目錄隱藏資料夾、系統應用目錄及 `~/.config` / `~/.local/share`（最多深入 8 層），直接辨識 **Pi / OpenClaw 巢狀對話格式**（如 **Pi**、**Multica**、**AutoClaw**、**Hanako**），以及 **WorkBuddy AI**、深層巢狀 **Claude Desktop / Cowork 魔改端**（如 **Claude-3p**）與 **DeepSeek CLI**。支援單檔多會話拆分、`.jsonl.zst` 壓縮日誌、自動過濾自身歸檔雜訊，新增／修改／刪除後立即重掃；點擊工作階段可直接開啟外掛內唯讀對話回放（自動隱藏無效的跳轉按鈕），選單列圖示與診斷狀態卡片也同步穩固。",
      "",
      "- **立即試試**：打開「**設定 → 記錄 → 來源與掃描 → 自訂追蹤源**」點「**掃描發現**」一鍵加入（若歷史早於預設 14 天視窗，可點亮卡片 `☆` 設為主力讀取全部歷史）。",
      "",
      "### 日誌 / 週報 / 月報一鍵成文，自動記錄支援專案雙鏈",
      "在日記控制區的「**更多 → 工作日誌**」裡，現在可以直接切換產生 **日誌 / 週報 / 月報**：Agent Deck 會把所選時段的任務記錄（包含同一任務的多輪結論）整理成一篇連貫短文、不含任何隱藏註釋，存到 `` `" + resolveDataPaths(settings).worklogDir + "/` ``，並沿用你目前的日記命名格式自動取名與預覽（例如 `2026_12_06.md`、`2026_W49.md`、`2026_12.md`，若啟用 Periodic Notes 則跟隨週報/月報格式）。支援補寫往期，重生成時保留 `` `## 手写补充` `` 之後的手寫內容，也可在「設定 → 記錄 → 工作日誌」替換自訂提示詞。想讓自動記錄標題直接連向專案筆記？打開「**更多 → 自動記錄專案加雙鏈**」（或「設定 → 記錄 → 記錄規則細則」）開啟「**專案字首加雙鏈（`[[專案]]`）**」，新紀錄就會寫成 `` `[[專案]] -> 任務名` ``，同一彈窗也能按「僅目前日記 / 最近 7 篇 / 最近 30 篇 / 全部往期 / 自選往期」一鍵補齊舊日記，自動略過私密/排除筆記與含非法連結字元的名稱。在側欄 Agents 面板移出或停用的助手也會同步從 14 天統計圖圖例隱藏（柱體已記錄用時完整保留），頂部日記操作列上下間距也已統一對齊。",
      "",
      "- **立即試試**：點日記控制區的「更多 → 工作日誌」體驗日誌 / 週報 / 月報，或點「更多 → 自動記錄專案加雙鏈」開啟開關並補齊往期日記。",
      "",
      "### 任務優先順序、全小寫關鍵詞、Obsidian Tasks 語法相容、待派發佇列與定時任務",
      "相容 **Obsidian Tasks** 外掛語法：直接讀取你在 Tasks 設定的自訂狀態符號（如 `[/]`、`[i]` 等），可在既有任務下掛載 AI 工作階段記錄並手動完成，同時完整保留到期/排程日期（`📅`）、重複規則（`🔁`）與手寫塊號。",
      "",
      "可用 `[#A]` / `[#B]` / `[#C]`（也支援簡寫 `A` / `B` / `C`）標記優先順序，搭配行內進度（`50%`）、全小寫關鍵詞（`todo` / `doing` / `done`）、複選框或編號列表拖曳派活，以及 `⌘⌥↓` / `Ctrl+Alt+↓` 快速成組：",
      "",
      "- TODO [#A] 高優先順序：中午前覆核發版阻塞項",
      "- DOING [#B] 中優先順序：潤飾更新亮點說明 50%",
      "- TODO [#C] 低優先順序：整理補充參考連結",
      "- todo 練習全小寫關鍵詞：檢查閱讀檢視著色與圖示",
      "- [ ] 練習複選框待辦（可直接拖曳到右側欄任意 AI 卡片派活）",
      "- [ ] 練習 Obsidian Tasks 語法相容：保留自訂狀態、日期與重複規則 📅 2026-12-10 🔁 every week",
      "1. 練習編號列表 A（框選 1 與 2 後按 `⌘⌥↓` / `Ctrl+Alt+↓` 一鍵縮排成組）",
      "2. 練習編號列表 B（自動收進新建母項下層，不會打斷序號語義）",
      "- todo4AI 練習待派發項目：停留在目前筆記時可直接在側欄頂部預覽待派發佇列（不必送出）",
      "",
      "開啟「**設定 → 委派 → 多任務與終端 → 日記任務定時派發**」後，定時排程只會掃描日記，因此下面三行放在本練習頁不會誤觸發，可放心查看語法或複製到目標日期日記中試用（錯過預約分鐘會翻為 `PAUSED` 並附帶 `⏰` 提示）：",
      "",
      "- TODO 09:00 @codex 核對昨日數據",
      "- TODO [#A] 09:30 @claude 整理今日晨會重點",
      "- TODO A 14:00 @codex",
      "  - 結合 `[[雙鏈上下文協議]]` 檢查待處理風險並列出清單",
      "",
      "### 個人長期記憶全面升級：看得見的知識網路、輕鬆審閱與外部 AI 隨用隨查",
      "沉澱下來的偏好、專案經驗與常用規則會自動整理成簡短好讀的記憶卡片，在 Obsidian **關聯圖譜**裡連向對應主題、專案與原始日記；支援一鍵圖譜分組配色、衝突發現、表格瀏覽與過期自動歸檔恢復。在「記憶看板」裡可依狀態篩選或批次確認本人日誌記憶，點「逐條審閱」也能就地確認、拒絕與裁決衝突；派活時更精準挑出相關經驗，並支援外部 AI 按需查詢或提議補充記憶供你把關（仍為單檔模式時可先點「遷移到一文一條記憶庫（推薦）」啟用完整體驗）。",
      "",
      `![記憶圖譜總覽：按專案與主題聚類的個人知識網路](${IMG_CDN_BASE}/memory-graph-overview.webp)`,
      "",
      `![記憶圖譜詳情：點選任意節點檢視記憶內容、來源與關聯](${IMG_CDN_BASE}/memory-graph-detail.webp)`,
      "",
      "- **立即試試**：打開「設定 → Dreaming → 記憶庫工作區」（點「開啟記憶看板」、展開「圖譜與庫維護」應用圖譜預設，或點「逐條審閱」），或在指令面板搜尋 `記憶：開啟記憶看板（按狀態分列，可拖拽）`。",
      "",
      "### 委派與續聊自由指定工作目錄，列表項隨手一拖就能派活",
      "派發任務或在專案工作台編排小隊時，可以自由挑選專案資料夾、直接瀏覽本機目錄或切回「庫根目錄（不指定專案）」，系統會自動記住最近使用過的工作目錄，Windows 路徑與終端交接也更順暢；續聊或回覆提問時也會顯示目前工作目錄，原目錄遺失時會自動切換復原。同時支援把無序、有序或核取方塊列表項直接拖到側欄 AI 卡片派活或拖到會話卡綁定，支援全小寫任務關鍵詞（`todo` / `doing` / `done`），閱讀檢視也能直接預覽乾淨的唯讀看板與四種 AI 記錄檢視。",
      "",
      `![互動看板與側欄拖拽派發體驗](${IMG_CDN_BASE}/fractal-board-views.webp)`,
      "",
      "- **立即試試**：派發任務時挑選或瀏覽工作目錄，或直接把任意列表項拖到側欄 AI 卡片上。",
      "",
      "### 支援擴展至 22 家 AI 助手與 11 家主力終端，日記記錄更清爽",
      "新加入對 **ChatCut**（桌面版只讀追蹤並讀取本機真實 token 用量；在側欄點 `☆` 設為主力 Agent 即可掃描往日會話）、**Trae**、**Orca**、**TeleAgent（星辰超級智能體）**、**Cindy**、**Kimi Code**、**豆包工作** 與 **Gemini CLI** 的支援，並為 Cursor、Kimi Code、Gemini CLI 與 Trae 補齊後台委派（已裝對應命令列時支援後台直派，未裝則自動改用桌面交接），聚合客戶端啟動的底層會話也會自動去重。終端清單擴展到 **11 家**（新增 Ghostty、WezTerm、Kitty、Alacritty、cmux、tmux）；日記裡的圓圈輪次徽標與助手圖示更精緻，子代理過程可隨母任務折疊，取消歸檔或續聊舊對話也會自動接回追蹤。",
      "",
      `![Agent Deck 支援的多家 AI 助手](${IMG_CDN_BASE}/agents.webp)`,
      "",
      "- **立即試試**：打開「設定 → 記錄（或 委派）」點 `重新偵測 Harness` 識別本機工具，並在「設定 → 委派 → 公共終端與其餘 Agent」選擇 `主力終端`。",
      "",
      "---",
      "",
      "> [!tip] 下面是互動練習區（不會影響真實記錄與統計）",
      `> 以下內容全是本地範例，你可以放心拖曳看板卡片、切換檢視或體驗下鑽，**不會動到真實 AI 會話與日記**。隨時可在指令面板搜尋 \`開啟 ${SHOWCASE_VERSION} 新功能示例筆記\` 重開本頁。`,
      "",
      "## 2. 動手試試：原地看板（拖曳、分組與下鑽）",
      "",
      `![同一份清單，隨時切進看板模式拖曳整理](${IMG_CDN_BASE}/fractal-board-views.webp)`,
      "",
      `- TODO 新版本發布清單（試試點右上角「按狀態分列 / 按子組分列 · 小隊 / 拆解 · 切回大綱」） ^${SHOWCASE_BOARD_KEY}`,
      "  - DOING 第一階段：整理需求與初稿 ^ad-demo-p1",
      "    - DONE 整理近期使用者回饋與高頻建議 @codex",
      "      - 💬 第1輪：已歸納出最受期待的 5 個方向，按優先順序排好。",
      "    - DOING [#A] 撰寫更新亮點介紹與配圖說明 50% @claude",
      "      - 💬 第1輪：初稿已完成，重點突出了前後對比與上手步驟。",
      "    - DELEGATED 核對相關說明筆記的說法是否一致 @opencode",
      "      - 📋 正在比對多篇筆記裡的名稱與語氣。",
      "  - TODO 第二階段：潤飾與發布 ^ad-demo-p2",
      "    - NEEDOK 確認這週二早上是否同步發出更新通知 @claude",
      "      - ❓ 更新通知定在週二早上 9 點發出，還是改到週四比較好？",
      "    - TOREVIEW 終稿校對多語介紹頁 @codex",
      "      - 💬 第1輪：錯別字與連結都檢查過了，等你最後確認。",
      "  - TODO [#B] 準備社群貼文用的示範截圖 @qoder",
      `  - ![[${noteLink}#^${SHOWCASE_MIRROR_SOURCE_KEY}]]`,
      "",
      "## 3. 動手試試：同一條 AI 記錄的四種檢視",
      "",
      `![大綱、表格、卡片、時間線四種檢視一鍵切換](${IMG_CDN_BASE}/ai-record-views.webp)`,
      "",
      "點每條記錄右側的檢視按鈕（`大綱 · 表格 · 卡片 · 時間線`，閱讀檢視同樣可預覽），可點 `⋯ 更多 N` / `› 收起 N` 折疊或展開歷史輪次，右鍵任意一輪可 **Pin 為關鍵記錄** 或原地重派，拖曳行尾把手可掛為父項子塊，框選多條後按 `⌘⌥↓` / `Ctrl+Alt+↓` 也能一鍵成組：",
      "",
      `- DOING 🤖 練習記錄 · 表格檢視 ^${SHOWCASE_RECORD_KEYS.table}`,
      "  - ❓ 第1輪：幫我總結這週的專案進度，標出卡住的地方。",
      "  - 📋 已瀏覽本週日記與進行中的任務清單。",
      "  - 💬 第1輪：本週完成 4 項重點進度，另有 1 項設計稿待確認。",
      "  - ❓ 第2輪：濃縮成週一晨會可直接念的 3 條重點。",
      "  - 💬 第2輪：已整理好 3 條精簡版晨會匯報。",
      "  - ⏱ 練習佔位 12 分鐘（不計入真實統計）",
      "",
      `- DONE 🤖 練習記錄 · 卡片檢視 ^${SHOWCASE_RECORD_KEYS.cards}`,
      "  - ❓ 第1輪：幫我比較會場附近三家飯店的優缺點。",
      "  - 📋 已對比步行距離、安靜程度與取消政策。",
      "  - 💬 第1輪：已排出推薦順序，並附上大致預算與注意事項。",
      "  - ❓ 第2輪：列一份出發前的簡短確認清單。",
      "  - 💬 第2輪：已補上發票、入住時間與交通路線提醒。",
      "  - ⏱ 練習佔位 9 分鐘（不計入真實統計）",
      "",
      `- DOING 🤖 練習記錄 · 時間線檢視 ^${SHOWCASE_RECORD_KEYS.timeline}`,
      "  - ❓ 第1輪：幫我起草一份 10 分鐘的 AI 筆記工作流分享大綱。",
      "  - 📋 按「開場痛點 → 現場示範 → 3 個可帶走的方法」拆解。",
      "  - 💬 第1輪：每頁重點與節奏時間已排好。",
      "  - ❓ 第2輪：壓縮前半段，把現場示範拉長到 4 分鐘。",
      "  - 💬 第2輪：開場已縮至 90 秒，示範步驟更充裕。",
      "  - ⏱ 練習佔位 15 分鐘（不計入真實統計）",
      "",
      `- DONE 🤖 練習記錄 · 大綱檢視 ^${SHOWCASE_RECORD_KEYS.outline}`,
      "  - ❓ 第1輪：關掉所有外掛後，這些筆記還能正常讀嗎？",
      "  - 💬 第1輪：全部都是純淨的 Markdown 原文，換任何編輯器看都清清楚楚。",
      "  - ⏱ 練習佔位 6 分鐘（不計入真實統計）",
      "",
      "> [!example] 自動記錄專案雙鏈與工作日誌檔名預覽",
      "> - 補雙鏈前：`` `- DONE 🤖 **新版本發布 -> 整理使用者回饋**` ``",
      "> - 開啟雙鏈後：`` `- DONE 🤖 **[[新版本發布]] -> 整理使用者回饋**` ``",
      "> - 依目前日記格式產生的檔名：`2026_12_06.md`（日誌）· `2026_W49.md`（週報）· `2026_12.md`（月報）",
      "",
      "## 4. 跨處同步的鏡像任務（與上方看板連動）",
      "",
      `- DOING 調整深色與淺色模式的視覺細節 ^${SHOWCASE_MIRROR_SOURCE_KEY}`,
      "  - 這一條被上方看板直接引用。試著把這裡的 `DOING` 改成 `DONE`，上方看板裡的對應卡片會一起變狀態。",
      "",
      "## 5. 筆記當背景、常用技能與個人記憶庫",
      "",
      `![像表格一樣瀏覽與修改你的個人記憶庫](${IMG_CDN_BASE}/memory-base.webp)`,
      "",
      "- TODO 結合 `[[雙鏈上下文協議]]`、`[[技能/media-to-obsidian-outline]]` 與 `[[範例-task]]` 推進任務（練習條目，不必真的發送）",
      "  - **用雙鏈把筆記交給 AI**：在任務裡連上相關筆記，派活時會自動帶上背景資料，不必來回複製貼上。",
      "  - **把常用流程存成技能卡**：寫作規範、分析套路都能做成筆記，需要時連上它就能直接複用。",
      "  - **看得見、改得動的個人記憶庫**：自動沉澱你的長期偏好與經驗，每條都是普通筆記，不對就刪、想改就改。",
      "  - **先看草稿再發送，在筆記裡直接續聊**：重要任務可以先生成草稿檢查再發；AI 有疑問時，直接在筆記裡寫下回答就能接著往下做。",
      "  - ❓ 第1輪（示範）：介紹頁應該寫得簡短直觀，還是把所有細節都列出來？",
      "  - ✍️ 答：簡短直觀、多配圖，把複雜細節藏在後面就好。",
      "  - 💬 第1輪：已把開頭改成通俗直觀的說法，並補上重點配圖。",
      "",
      "---",
      "",
      "## 6. 進階：多 AI 分批協作工作台（自動拆解、排批接力與失敗一鍵重派）",
      "",
      "複雜任務可以直接在工作台拆成「第 1 / 2 / 3 批」交給不同 AI 助手分工合作，前一批完成後自動帶著摘要接力下一批並由管家總結驗收。支援偵測同批修改衝突並一鍵錯峰、自動避開未安裝或額度受限的助手；中途有人反問或失敗時會保留後續批次佇列，回答問題、換助手或點「重派失敗項」就能無縫接著往下跑。",
      "",
      `![專案工作台：分批協調多 AI 分工接力](${IMG_CDN_BASE}/project-workbench.webp)`,
      "",
      "- TODO 練習用多 AI 目標：為新版本準備文件校對、單測補充與發版截圖三階段計畫（右鍵本行 -> 在專案工作臺拆解並分配小隊）",
      "",
      "- **立即試試**：點 Agent Deck 側欄頂部的「專案工作台」圖示、右鍵上方練習列點「在專案工作臺拆解並分配小隊」，或在指令面板執行 `開啟專案協作工作臺：小隊編排與拆解派發`。",
      "",
      "---",
      "",
      "## 7. 用戶群與回饋（Discord · 抖音 · 小紅書）",
      "",
      "- **Discord**（永久邀請，不過期、不限次數）：https://discord.gg/hVPpAnChv7",
      "- **抖音用戶群**：https://v.douyin.com/group/730667959339",
      "- **小紅書「agent deck 螺旋日程用户群」**：複製下面整段，打開小紅書 App 就能加入（12 月 17 日截止）：",
      "```",
      "0【全部复制—打开🍠APP】 12月17日截止，\"agent deck螺旋日程用户群\"欢迎有缘人 CZ3798 :/#s🐂🥭😊😘😏🥒🥭🍟🍟😗🐱🍌",
      "```",
      "- 也可以繼續在 [GitHub Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) 和 [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues) 提問與回饋。",
      "",
    ], lang).join("\n");
  }

  return withShowcaseToc([
    "# Agent Deck · 新功能速览与交互指南",
    "",
    "> [!info] 如何使用 Agent Deck？",
    "> 最简单的方案就是**什么也不做**：开着 Obsidian，然后用你最常用的 AI 去工作就可以了，过一会来看，这里会自动记录下你做过的事。",
    "> - **最短记录时长**：目前默认只有**累计活跃超过 1 分钟**的对话才会被自动记进日记（已归档的会话无论多短都会记录）；可以在「设置 → 记录 → 更多设置 → 最短记录时长（分钟）」里随时调低或改为 `0`。",
    "",
    "## 1. 本期新功能（What's New）",
    "",
    "### 跨笔记项目任务看板（6 主视图 × 注意力刻度尺 × 侧栏单项目联动）",
    "在统一的 **项目任务看板** 中一次看全项目过去、现在与未来的全部任务——自动汇总顶层项目笔记、子梳理日志、每日日记与外部会话，同一任务通过双链镜像归并到原文且不写出重复副本。",
    "- **6 主视图、可拖拽列序、3 档密度浮窗与右侧栏单项目联动**：支持 **待决策 / 进行中 / 待派发 / 智能体 / 看板 / 全部** 6 大视图（并在 `…` 菜单提供 **预估时间**，「看板 / 全部」支持拖拽列标题并持久化顺序）；顶栏吸顶输入条支持快速添加 TODO（未绑定项目笔记时提供绑定已有 / 新建笔记 / 添加到今日日记三选一）；左下角放大镜提供 **简洁 / 详情 / 技术** 3 档密度浮窗（`1/2/3` 快捷键），打开看板时右侧栏自动锁定仅展示当前项目。",
    `  - ![跨笔记项目任务看板与右侧栏「项目」单项目炭黑联动视图|640](${IMG_CDN_BASE}/project-task-board-overview.webp)`,
    "- **顶部这排彩色色块叫做「注意力刻度尺」与 Pin 快捷槽**：在侧栏「项目」和看板上方，这排色块与笔记关键字（进行中、待审批确认、暂停、已完成、失败）完全同源，柱体高度代表注意力量级、右侧叠瓦代表多轮对话深度；与「看板 / 全部」列序 1:1 映射，悬停防裁切预览、点击瞬时顶格定位（最多置顶 5 项到 **Pin 快捷槽**），打开看板时侧栏自动隐藏重复刻度尺。",
    `  - ![注意力刻度尺语义色、叠瓦深度、1:1 列序同步、悬停预览与 Pin 快捷槽说明|620](${IMG_CDN_BASE}/attention-ruler-guide.webp)`,
    "- **等距时间轴模式与 4 层独立筛选**：在刻度尺左上角切换 **列序 / 时间轴**（`7d / 30d / 90d / 全部`），按真实日期等距铺陈并标出周末淡灰带与月界线；独立开关 **任务 / 会话 / `/btw` / 记忆** 四层投影，无可靠日期的条目诚实收进右侧 **未标日期** 胶囊抽屉。",
    `  - ![注意力刻度尺等距时间轴模式：7d/30d/90d/全部窗口、4 层开关与未标日期胶囊|620](${IMG_CDN_BASE}/attention-ruler-time-axis.webp)`,
    "- **双模式实时搜索投影与步进定位**：在 **时间轴** 与 **列序** 任一模式下输入关键词，立即高亮命中条块并柔和压暗未命中项，琥珀圆点标记命中，通过 `i / N 命中 < >` 逐步跳转并同步定位 `/btw` 与记忆命中。",
    `  - ![注意力刻度尺双模式实时搜索投影与步进定位|620](${IMG_CDN_BASE}/attention-ruler-search-projection.webp)`,
    "- **单卡下钻专注批阅（步数标尺 × Grill-me / AI 拓展）**：双击或从卡片菜单进入分栏批阅视图，顶部步数标尺（`#1–#N` + `全部步骤 / ? 提问 / 问答` 筛选与新旧排序）联动右侧时间线，左侧支持子任务下钻，右上角可一键触发 **Grill-me** 追问澄清或 **AI 拓展**。",
    `  - ![单卡下钻专注批阅分栏：步数标尺、子任务下钻与 Grill-me / AI 拓展|620](${IMG_CDN_BASE}/project-board-focus-review.webp)`,
    "- **项目规则（`AGENTS.md` / `CLAUDE.md`）双向实时同步与 4 类参考资料**：直接无损读写本地项目的 `AGENTS.md` / `CLAUDE.md`（支持结构化 Goals / Non-Goals 与原文双模式及外部修改冲突保护），并可关联 **库内笔记 / 本地文件 / 库内文件夹 / 本地文件夹** 4 类参考资料。",
    `  - ![项目规则双向同步弹窗：AGENTS.md / CLAUDE.md 结构化与原文双模式及 4 类参考资料|460](${IMG_CDN_BASE}/project-board-rules-sync.webp)`,
    "- **Markdown 卡片与右键安全三角菜单**：卡片内分离任务状态与实时 AI 状态胶囊；右键菜单遵循安全三角原则，收拢二级分组状态菜单、优先级 / 预计耗时 `~30m` / 编辑标题 / 重要性、多选批量派发、置顶、单卡聚焦、**查看会话记录**、**Grill-me** 与 **AI 拓展**。",
    `  - ![卡片右键安全三角菜单：二级状态子菜单、查看会话记录与追问拓展入口|440](${IMG_CDN_BASE}/project-board-context-menu.webp)`,
    "- **让顶层项目笔记保持轻量干净**：在任一项目笔记属性加入 `type: project`（或登记项目文件夹）即可纳入看板；「外部会话自动挂镜像到同名项目笔记」默认关闭，顶层文件不再按天堆肥，AI 按入口地图按需读取子日志；点顶栏「**梳理日志**」可在 `log-folder` 创建日期梳理笔记并幂等追加至 `## 日志索引`，也可通过顶部 **项目日志** 胶囊条一键打开。",
    `  - ![顶栏新建梳理日志、项目日志胶囊条与轻量级 type: project 项目笔记结构|620](${IMG_CDN_BASE}/project-board-lightweight-logs.webp)`,
    "- **把每日日记与库内笔记一起纳入项目跟踪**：除顶层 `type: project` 笔记与独占目录 / `log-folder` 下的子梳理日志外，历史、当天与未来每日日记或库内任意笔记只要带 `[[项目]]` 双链、`project:` / `project-folder:` 属性、镜像嵌入（自动去重）或已绑定工作目录，都会归并进同一看板；支持通过 **全部来源** 下拉与 **含外部会话** 开关随时筛选。",
    `  - ![跨笔记来源筛选、含外部会话开关，以及梳理日志、每日日记与外部会话同屏汇总|620](${IMG_CDN_BASE}/project-board-multi-source.webp)`,
    "- **立即试试**：切到侧栏「**项目**」，按项目查看聚合后的会话，点项目行**下图**中红框的按钮就能打开该项目的任务看板（分形看板和命令面板也有入口）。",
    `  - ![侧栏「项目」聚合页，红框标出打开该项目任务看板的按钮|400](${IMG_CDN_BASE}/sidebar-project-task-board.webp)`,
    "",
    "### 本地项目文件夹、项目笔记软链接、日记分组与 `/btw` 旁问归档",
    "- **侧栏「项目」页管理本地文件夹与日记一键添加**：顶部切至「**项目**」（默认独立展示 **最近 7 天**）会自动同步你在各 AI 客户端（**Codex / Antigravity / DeepSeek Harness / OpenCode / T3 Code / Cursor**）中已添加的项目文件夹（自动排除临时测试目录，未登记杂散目录归入「独立会话」），支持手动 **添加项目文件夹**（近期 `0` 会话也常驻）以及每日日记顶部一键添加的 **尚未添加的项目文件夹**（`+ 项目名`，不改动日记正文）；支持 **置顶项目**、`A/B/C` 优先级、同组拖拽排序、备注、单条会话 `×`/右键「从侧边栏移除」及隐藏恢复，Codex 桌面端移动项目后也会自动同步归属；协作回顾 Dashboard 各板块支持折叠，项目前 10 / 模型前 5 可一键展开全部。",
    "- **绑定项目笔记与 Codex / DeepSeek Harness 可逆软链接**：点项目行笔记图标可绑定库内任意 Markdown 笔记一键打开；本地项目确认时默认勾选自动注入，会在项目根目录创建 `AGENTS.local.md` 软链接并向 `AGENTS.md` 追加可撤销读取提示（DeepSeek Harness 载入规则上下文，Codex 按提示读取；仅选可信笔记且勿提交到 Git，换绑或改为私密前通过「**更多项目操作 → 项目笔记软链接…**」一键解除）。",
    "- **日记排序与按项目分组、跨天续聊进度、行内追问与 `/btw`**：每日日记顶部（编辑与阅读视图均支持）与侧栏总览可切换 **日记排序** 并开关 **按项目分组**；今日日记的跨天续聊引用（`- 📎 续聊`）只读显示当前轮次、状态、步骤与 Token 实时进度；多轮后台记录与已结算问答默认折叠，未答 `❓` 与已结束任务可一键行内「**回复**」「**继续追问**」或进回复信箱处理；`/btw` 旁问隔离于主任务外并在对话弹窗以折叠抽屉回看。",
    "- **近期体验与性能升级（v1.28.0–v1.29.0）**：本机 `state.sqlite` v2 与单写设备分片实现多设备 Obsidian Sync 隔离；行为驱动自适应侧栏引导；大库冷扫 8 路并发优化至 3 秒内打开。",
    "",
    "### 跨 Agent 任务接力与按条共享记忆发布",
    "",
    "- **换 Agent 接力继续未完成工作**：在任意任务块右键（或分形看板卡片菜单）可选 **插入交接记录（自动预填）** 与 **复制交接包（粘贴到任意客户端）**；换棒重派保留 linked git worktree 目录、校验实物产物与未提交改动，外部/封闭客户端（如 Orca、网页端等）也可直接粘贴干净交接包无缝接手。",
    "- **按条/按项目发布可移植共享记忆**：在 **逐条审阅** 或命令面板切换单条「共享」（`scope: shared`，记忆看板卡片同步展示「已共享」徽章），或按项目批量共享已确认条目；支持自动可移植链接重写、私密来源脱敏导出与 `_published.md` 差集一键撤回（相关按钮收敛在 **设置 → Dreaming → 与其他 Agent 共享记忆 → 更多设置**，支持改共享状态后自动或一键通知重发布，并支持 `--scope shared` 只读 CLI/MCP）。",
    "",
    `![跨 Agent 任务交接右键菜单与自动预填交接子树](${IMG_CDN_BASE}/task-handoff-relay.webp)`,
    "",
    "### 支持 SSH 远端服务器追踪：8 款 CLI 增量同步与按主机筛选",
    "在远程 Linux 或云端服务器上跑 AI 写代码，也能和本机记录一起统一查看。**SSH 远端服务器**直接复用本机 `~/.ssh/config` 与 `ssh-agent` 进行免密增量同步，覆盖 **8 款 CLI**（**Claude Code**、**Codex**、**OpenCode**、**Antigravity**、**Gemini CLI**、**Hermes**、**Kimi CLI** 与 **DeepSeek Harness / DSH**），数据库型日志会采用安全快照读取，主机离线时自动退避。侧栏「**现在 / 最近**」与「**协作回顾 Dashboard**」新增按主机筛选，远程项目自动以 `<主机名>:<项目名>` 与本机区分，并支持弹窗只读回放；同时补齐了本机与远端 **Antigravity** 对话弹窗的正文回放与归档。",
    "",
    "- **立即试试**：打开「**设置 → 记录 → 来源与扫描 → SSH 远端服务器**」从 `~/.ssh/config` 选择主机并测试连接，随后即可在侧栏或 Dashboard 按主机筛选查看。",
    "",
    "### 自定义追踪源全面强化：覆盖 Pi 生态与更多企业魔改客户端",
    "「**自定义追踪源**」现已打通更多企业魔改与社区衍生客户端：点击「**扫描发现**」会更深入检查家目录隐藏文件夹、系统应用目录及 `~/.config` / `~/.local/share`（最多深入 8 层），直接识别 **Pi / OpenClaw 嵌套对话格式**（如 **Pi**、**Multica**、**AutoClaw**、**Hanako**），以及 **WorkBuddy AI**、深层嵌套 **Claude Desktop / Cowork 魔改端**（如 **Claude-3p**）与 **DeepSeek CLI**。支持单文件多会话拆分、`.jsonl.zst` 压缩日志、自动过滤自身归档噪声，新增／修改／删除后立即重扫；点击会话可直接打开插件内只读对话回放（自动隐藏无效的跳转按钮），菜单栏图标与诊断状态卡片也同步稳固。",
    "",
    "- **立即试试**：打开「**设置 → 记录 → 来源与扫描 → 自定义追踪源**」点「**扫描发现**」一键添加（若历史早于默认 14 天窗口，可点亮卡片 `☆` 设为主力读取全部历史）。",
    "",
    "### 日志 / 周报 / 月报一键成文，自动记录支持项目双链",
    "在日记控制区的「**更多 → 工作日志**」里，现在可以直接切换生成 **日志 / 周报 / 月报**：Agent Deck 会把所选周期的任务记录（包含同一任务的多轮结论）整理成一篇连贯短文、不含任何隐藏注释，保存到 `` `" + resolveDataPaths(settings).worklogDir + "/` ``，并按当前日记命名格式自动取名与预览（例如 `2026_12_06.md`、`2026_W49.md`、`2026_12.md`，若启用 Periodic Notes 则跟随其周报/月报格式）。支持补写往期，再次生成时保留 `` `## 手写补充` `` 之后的手写内容，也可在「设置 → 记录 → 工作日志」替换自定义提示词。想让自动记录标题直接连向项目笔记？打开「**更多 → 自动记录项目加双链**」（或「设置 → 记录 → 记录规则细则」）开启「**项目前缀加双链（`[[项目]]`）**」，新记录就会写成 `` `[[项目]] -> 任务名` ``，同一弹窗还能按「仅当前日记 / 最近 7 篇 / 最近 30 篇 / 全部往期 / 自选往期」一键补齐已有日记，自动跳过私密/排除笔记与含非法链接字符的名称。在侧栏 Agents 面板移出或禁用的助手也会同步从 14 天统计图图例隐藏（柱体已记录用时完整保留），顶部日记操作栏上下间距也已统一对齐。",
    "",
    "- **立即试试**：点日记操作区的「更多 → 工作日志」体验日志 / 周报 / 月报，或点「更多 → 自动记录项目加双链」开启开关并补齐往期日记。",
    "",
    "### 任务优先级、全小写关键词、Obsidian Tasks 语法兼容、待派发队列与定时任务",
    "兼容 **Obsidian Tasks** 插件语法：直接读取你在 Tasks 里配置的自定义状态符号（如 `[/]`、`[i]` 等），可在已有任务下追加 AI 会话记录并手动完成，同时完整保留到期/排程日期（`📅`）、重复规则（`🔁`）和手写块号。",
    "",
    "可用 `[#A]` / `[#B]` / `[#C]`（也支持简写 `A` / `B` / `C`）标记优先级，搭配行内进度（`50%`）、全小写关键词（`todo` / `doing` / `done`）、复选框或编号列表拖拽派活，以及 `⌘⌥↓` / `Ctrl+Alt+↓` 快速成组：",
    "",
    "- TODO [#A] 高优先级：中午前复核发版阻塞项",
    "- DOING [#B] 中优先级：润色更新亮点说明 50%",
    "- TODO [#C] 低优先级：整理补充参考链接",
    "- todo 练习全小写关键词：检查阅读视图着色与图标",
    "- [ ] 练习复选框待办（可直接拖拽到右侧栏任意 AI 卡片派活）",
    "- [ ] 练习 Obsidian Tasks 语法兼容：保留自定义状态、日期与重复规则 📅 2026-12-10 🔁 every week",
    "1. 练习编号列表 A（框选 1 与 2 后按 `⌘⌥↓` / `Ctrl+Alt+↓` 一键缩排成组）",
    "2. 练习编号列表 B（自动收进新建母项下层，不会打断序号语义）",
    "- todo4AI 练习待派发项目：停留在当前笔记时可直接在侧栏顶部预览待派发队列（不必发送）",
    "",
    "开启「**设置 → 委派 → 多任务与终端 → 日记任务定时派发**」后，定时调度只会扫描日记，因此下面三行放在本练习页不会误触发，可放心查看语法或复制到目标日期日记中试用（错过预约分钟会翻为 `PAUSED` 并附带 `⏰` 提示）：",
    "",
    "- TODO 09:00 @codex 核对昨日数据",
    "- TODO [#A] 09:30 @claude 整理今日晨会要点",
    "- TODO A 14:00 @codex",
    "  - 结合 `[[双链上下文协议]]` 检查待处理风险并列出清单",
    "",
    "### 个人长期记忆全面升级：看得见的知识网络、轻松审阅与外部 AI 随用随查",
    "沉淀下来的偏好、项目经验与常用规则会自动整理成简短好读的记忆卡片，在 Obsidian **关系图谱**里连向对应主题、项目与原始日记；支持一键图谱分组配色、冲突发现、表格浏览与过期自动归档恢复。在「记忆看板」里可按状态筛选或批量确认本人日志记忆，点「逐条审阅」也能就地确认、拒绝与裁决冲突；派活时更精准挑出相关经验，并支持外部 AI 按需查询或提议补充记忆供你把关（仍为单文件模式时可先点「迁移到一文一条记忆库（推荐）」启用完整体验）。",
    "",
    `![记忆图谱总览：按项目与主题聚类的个人知识网络](${IMG_CDN_BASE}/memory-graph-overview.webp)`,
    "",
    `![记忆图谱详情：点击任意节点查看记忆内容、来源与关联](${IMG_CDN_BASE}/memory-graph-detail.webp)`,
    "",
    "- **立即试试**：打开「设置 → Dreaming → 记忆库工作区」（点「打开记忆看板」、展开「图谱与库维护」应用图谱预设，或点「逐条审阅」），或在命令面板搜索 `记忆：打开记忆看板（按状态分列，可拖拽）`。",
    "",
    "### 委派与续聊自由指定工作目录，列表项随手一拖就能派活",
    "派发任务或在项目工作台编排小队时，可以自由挑选项目文件夹、直接浏览本地目录或切回「库根目录（不指定项目）」，系统会自动记住最近使用过的工作目录，Windows 路径与终端交接也更顺畅；续聊或回复提问时也会显示当前工作目录，原目录丢失时会自动切换恢复。同时支持把无序、有序或复选框列表项直接拖到侧栏 AI 卡片派活或拖到会话卡绑定，支持全小写任务关键词（`todo` / `doing` / `done`），阅读视图也能直接预览干净的只读看板与四种 AI 记录视图。",
    "",
    `![互动看板与侧栏拖拽派发体验](${IMG_CDN_BASE}/fractal-board-views.webp)`,
    "",
    "- **立即试试**：派发任务时挑选或浏览工作目录，或直接把任意列表项拖到侧栏 AI 卡片上。",
    "",
    "### 支持扩展至 22 家 AI 助手与 11 家主力终端，日记记录更清爽",
    "新加入对 **ChatCut**（桌面版只读追踪并读取本机真实 token 用量；在侧栏点 `☆` 设为主力 Agent 即可扫描往日会话）、**Trae**、**Orca**、**TeleAgent（星辰超级智能体）**、**Cindy**、**Kimi Code**、**豆包工作** 与 **Gemini CLI** 的支持，并将后台委派扩展到 Cursor、Kimi Code、Gemini CLI 与 Trae（已装对应命令行时支持后台直派，未装则自动改用桌面交接），聚合客户端拉起的底层会话也会自动去重。终端清单扩展到 **11 家**（新增 Ghostty、WezTerm、Kitty、Alacritty、cmux、tmux）；日记里的圆圈轮次徽标与助手图标更精致，子代理过程可随母任务折叠，取消归档或续聊旧对话也会自动接回追踪。",
    "",
    `![Agent Deck 支持的多家 AI 助手](${IMG_CDN_BASE}/agents.webp)`,
    "",
    "- **立即试试**：打开「设置 → 记录（或 委派）」点 `重新检测 Harness` 识别本机工具，并在「设置 → 委派 → 公共终端与其余 Agent」选择 `主力终端`。",
    "",
    "---",
    "",
    "> [!tip] 下面是互动练习区（不会影响真实记录与统计）",
    `> 以下内容全是本地示例，你可以放心拖拽看板卡片、切换视图或体验下钻，**不会动到真实 AI 会话和日记**。随时可在命令面板搜索 \`打开 ${SHOWCASE_VERSION} 新功能示例笔记\` 重开本页。`,
    "",
    "## 2. 动手试试：原地看板（拖拽、分组与下钻）",
    "",
    `![同一份清单，随时切进看板模式拖拽整理](${IMG_CDN_BASE}/fractal-board-views.webp)`,
    "",
    `- TODO 新版本发布清单（试试点右上角「按状态分列 / 按子组分列 · 小队 / 拆解 · 切回大纲」） ^${SHOWCASE_BOARD_KEY}`,
    "  - DOING 第一阶段：整理需求与初稿 ^ad-demo-p1",
    "    - DONE 整理近期用户反馈与高频建议 @codex",
    "      - 💬 第1轮：已归纳出最受期待的 5 个方向，按优先级排好。",
    "    - DOING [#A] 撰写更新亮点介绍与配图说明 50% @claude",
    "      - 💬 第1轮：初稿已完成，重点突出了前后对比和上手步骤。",
    "    - DELEGATED 核对相关说明笔记的说法是否一致 @opencode",
    "      - 📋 正在比对多篇笔记里的名称与语气。",
    "  - TODO 第二阶段：润色与发布 ^ad-demo-p2",
    "    - NEEDOK 确认这周二早上是否同步发出更新通知 @claude",
    "      - ❓ 更新通知定在周二早上 9 点发出，还是改到周四比较好？",
    "    - TOREVIEW 终稿校对多语介绍页 @codex",
    "      - 💬 第1轮：错别字和链接都检查过了，等你最后确认。",
    "  - TODO [#B] 准备社交动态用的演示截图 @qoder",
    `  - ![[${noteLink}#^${SHOWCASE_MIRROR_SOURCE_KEY}]]`,
    "",
    "## 3. 动手试试：同一条 AI 记录的四种视图",
    "",
    `![大纲、表格、卡片、时间线四种视图一键切换](${IMG_CDN_BASE}/ai-record-views.webp)`,
    "",
    "点每条记录右侧的视图按钮（`大纲 · 表格 · 卡片 · 时间线`，阅读视图同样可预览），可点 `⋯ 更多 N` / `› 收起 N` 折叠或展开历史轮次，右键任意一轮可 **Pin 为关键记录** 或原地重派，拖拽行尾把手可挂为父项子块，框选多条后按 `⌘⌥↓` / `Ctrl+Alt+↓` 也能一键成组：",
    "",
    `- DOING 🤖 练习记录 · 表格视图 ^${SHOWCASE_RECORD_KEYS.table}`,
    "  - ❓ 第1轮：帮我总结这周的项目进度，标出卡住的地方。",
    "  - 📋 已浏览本周日记和进行中的任务清单。",
    "  - 💬 第1轮：本周完成 4 项重点进度，另有 1 项设计稿待确认。",
    "  - ❓ 第2轮：浓缩成周一晨会可以直接念的 3 条重点。",
    "  - 💬 第2轮：已整理好 3 条精简版晨会汇报。",
    "  - ⏱ 练习占位 12 分钟（不计入真实统计）",
    "",
    `- DONE 🤖 练习记录 · 卡片视图 ^${SHOWCASE_RECORD_KEYS.cards}`,
    "  - ❓ 第1轮：帮我比较会场附近三家酒店的优缺点。",
    "  - 📋 已对比步行距离、安静程度与取消政策。",
    "  - 💬 第1轮：已排出推荐顺序，并附上大致预算与注意事项。",
    "  - ❓ 第2轮：列一份出发前的简短确认清单。",
    "  - 💬 第2轮：已补上发票、入住时间与交通路线提醒。",
    "  - ⏱ 练习占位 9 分钟（不计入真实统计）",
    "",
    `- DOING 🤖 练习记录 · 时间线视图 ^${SHOWCASE_RECORD_KEYS.timeline}`,
    "  - ❓ 第1轮：帮我起草一份 10 分钟的 AI 笔记工作流分享大纲。",
    "  - 📋 按「开场痛点 → 现场演示 → 3 个可带走的方法」拆解。",
    "  - 💬 第1轮：每页重点与节奏时间已排好。",
    "  - ❓ 第2轮：压缩前半段，把现场演示拉长到 4 分钟。",
    "  - 💬 第2轮：开场已缩至 90 秒，演示步骤更充裕。",
    "  - ⏱ 练习占位 15 分钟（不计入真实统计）",
    "",
    `- DONE 🤖 练习记录 · 大纲视图 ^${SHOWCASE_RECORD_KEYS.outline}`,
    "  - ❓ 第1轮：关掉所有插件后，这些笔记还能正常读吗？",
    "  - 💬 第1轮：全部都是纯净的 Markdown 原文，换任何编辑器看都清清楚楚。",
    "  - ⏱ 练习占位 6 分钟（不计入真实统计）",
    "",
    "> [!example] 自动记录项目双链与工作日志文件名预览",
    "> - 补双链前：`` `- DONE 🤖 **新版本发布 -> 整理用户反馈**` ``",
    "> - 开启双链后：`` `- DONE 🤖 **[[新版本发布]] -> 整理用户反馈**` ``",
    "> - 按当前日记格式生成的文件名：`2026_12_06.md`（日志）· `2026_W49.md`（周报）· `2026_12.md`（月报）",
    "",
    "## 4. 跨处同步的镜像任务（与上方看板联动）",
    "",
    `- DOING 调整深色与浅色模式的视觉细节 ^${SHOWCASE_MIRROR_SOURCE_KEY}`,
    "  - 这一条被上方看板直接引用。试着把这里的 `DOING` 改成 `DONE`，上方看板里的对应卡片会一起变状态。",
    "",
    "## 5. 笔记当背景、常用技能与个人记忆库",
    "",
    `![像表格一样浏览和修改你的个人记忆库](${IMG_CDN_BASE}/memory-base.webp)`,
    "",
    "- TODO 结合 `[[双链上下文协议]]`、`[[技能/media-to-obsidian-outline]]` 与 `[[示例-task]]` 推进任务（练习条目，不必真的发送）",
    "  - **用双链把笔记交给 AI**：在任务里连上相关笔记，派活时会自动带上背景资料，不用来回复制粘贴。",
    "  - **把常用流程存成技能卡**：写作规范、分析套路都能做成笔记，需要时连上它就能直接复用。",
    "  - **看得见、改得动的个人记忆库**：自动沉淀你的长期偏好与经验，每条都是普通笔记，不对就删、想改就改。",
    "  - **先看草稿再发送，在笔记里直接续聊**：重要任务可以先生成草稿检查再发；AI 有疑问时，直接在笔记里写下回答就能接着往下做。",
    "  - ❓ 第1轮（示范）：介绍页应该写得简短直观，还是把所有细节都列出来？",
    "  - ✍️ 答：简短直观、多配图，把复杂细节藏在后面就好。",
    "  - 💬 第1轮：已把开头改成通俗直观的说法，并补上重点配图。",
    "",
    "---",
    "",
    "## 6. 进阶：多 AI 分批协作工作台（自动拆解、排批接力与失败一键重派）",
    "",
    "复杂任务可以直接在工作台拆成「第 1 / 2 / 3 批」交给不同 AI 助手分工合作，前一批完成后自动带着摘要接力下一批并由管家总结验收。支持检测同批修改冲突并一键错峰、自动避开未安装或额度受限的助手；中途有人反问或失败时会保留后续批次队列，回答问题、换助手或点「重派失败项」就能无缝接着往下跑。",
    "",
    `![项目工作台：分批协调多 AI 分工接力](${IMG_CDN_BASE}/project-workbench.webp)`,
    "",
    "- TODO 练习用多 AI 目标：为新版本准备文档校对、单测补充与发版截图三阶段计划（右键本行 -> 在项目工作台拆解并分配小队）",
    "",
    "- **立即试试**：点 Agent Deck 侧栏顶部的「项目工作台」图标、右键上方练习行点「在项目工作台拆解并分配小队」，或在命令面板运行 `打开项目协作工作台：小队编排与拆解派发`。",
    "",
    "---",
    "",
    "## 7. 用户群与反馈（Discord · 抖音 · 小红书）",
    "",
    "- **Discord**（永久邀请，不过期、不限次数）：https://discord.gg/hVPpAnChv7",
    "- **抖音用户群**：https://v.douyin.com/group/730667959339",
    "- **小红书「agent deck 螺旋日程用户群」**：复制下面整段，打开小红书 App 就能加入（12 月 17 日截止）：",
    "```",
    "0【全部复制—打开🍠APP】 12月17日截止，\"agent deck螺旋日程用户群\"欢迎有缘人 CZ3798 :/#s🐂🥭😊😘😏🥒🥭🍟🍟😗🐱🍌",
    "```",
    "- 也可以继续在 [GitHub Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) 和 [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues) 提问和反馈。",
    "",
  ], lang).join("\n");
}

export function buildStarterGuideMarkdown(lang = currentLanguage(), settings) {
  const paths = resolveDataPaths(settings);
  if (lang === "en") {
    return [
      "# Agent Deck — 3-Minute Quick Start",
      "",
      "> [!info] You only need two places",
      "> In daily use, just look at **Today's daily note** and the **Agent Deck sidebar on the right**. Leave Obsidian open while you work with your AI tools and sessions are logged automatically.",
      "",
      `## 1. What is inside \`${paths.root}\`? (No manual sorting needed)`,
      "",
      "Think of this folder as a background drawer. You do not need to organize it by hand, and deleting old items will never break your daily notes:",
      "",
      "| Folder | What it stores | Do you need to touch it? |",
      "| --- | --- | --- |",
      `| \`${paths.archiveDir}/\` | Completed tasks (\`已完成任务.md\`), merged long replies & transcripts (\`对话/\`), summaries (\`工作日志/\`) and exports (\`导出/\`) | Check past done work here |`,
      `| \`${paths.memoryDir}/\` | Distilled private memories (optional Dreaming); shared exports stay isolated in \`${paths.sharedDir}/\` | Review when useful |`,
      `| \`${paths.draftsDir}/\` & \`${paths.tasksDir}/\` | Optional drafts you created before sending and standalone task cards | Only when editing a draft |`,
      "",
      "**Why keep records at all?** Three uses: find old conclusions without digging through chat apps, attach past context when you ask the next AI, and optionally distill long-term memories later.",
      "",
      "## 2. Daily routine in 3 steps",
      "",
      "1. **Work normally** — keep your daily note in **Live Preview** (not Source Mode) so tables, badges, and folding look clean.",
      "2. **Tasks sort themselves** — AI records move into Doing / To do / Done automatically; if things ever look messy, click **Tidy** at the top of your daily note (or press `⌃⌥L` / `Ctrl+Alt+L`).",
      "3. **Archive when long** — click **Archive done** in the daily note bar to move finished AI tasks into one clean archive note.",
      "",
      "> [!tip] Using just Claude and DeepSeek?",
      "> You do not need multi-agent teams for everyday questions — just click the paper-plane icon at the end of a task line. For larger goals, split work simply: **Claude** handles core planning/writing while **DeepSeek** handles quick lookups, first drafts, or review. Web-only chats cannot be auto-tracked yet; install desktop/CLI clients such as Claude Code or DeepSeek Harness.",
      "",
      "## 3. Tiny interactive preview",
      "",
      "Try clicking the view switcher or fold button on the line below:",
      "",
      `- DONE 🤖 Practice record · One-glance table ^${STARTER_RECORD_KEY}`,
      "  - ❓ Round 1: Where should I look every day?",
      "  - 💬 Round 1: Just today's daily note and the right sidebar — let the plugin manage attachments.",
      "  - ⏱ Practice placeholder (excluded from stats)",
      "",
      "---",
      "",
      "Want the full interactive sandbox and latest features? Run **Open 1.10.0 feature showcase note** from the Command Palette anytime.",
      "",
    ].join("\n");
  }

  if (lang === "zh-TW") {
    return [
      "# Agent Deck · 3 分鐘上手指南",
      "",
      "> [!info] 平時只要看兩個地方",
      "> 日常使用只需要看 **今日日記** 和 **右側的 Agent Deck 面板**。開著 Obsidian 照常和你的 AI 工具對話，它會自動把進度與結論記回來。",
      "",
      `## 1. \`${paths.root}\` 資料夾裡是什麼？（不用手動分類）`,
      "",
      "可以把這個資料夾當成外掛的後台抽屜，平時不需要自己整理分類；不想要的舊檔案刪掉也不會影響日記。",
      "",
      "| 資料夾 | 放什麼 | 需要手動管嗎？ |",
      "| --- | --- | --- |",
      `| \`${paths.archiveDir}/\` | 已完成任務（\`已完成任務.md\` / \`已完成任务.md\`）、長回答與會話封存（\`对话/\`）、總結（\`工作日志/\`）與匯出（\`导出/\`） | 想翻歷史完成項時看 |`,
      `| \`${paths.memoryDir}/\` | 可選的私有長期記憶；對外共享記憶獨立存放於 \`${paths.sharedDir}/\` | 偶爾回顧與修正 |`,
      `| \`${paths.draftsDir}/\`、\`${paths.tasksDir}/\` | 僅在你先寫草稿或建立獨立任務卡時產生 | 只有改草稿時才需要看 |`,
      "",
      "**記錄留下來有什麼用？** ① 跨天找回以前的結論，不用翻聊天記錄；② 下次派活自動帶上背景；③ 需要時可沉澱為長期記憶。",
      "",
      "## 2. 每天只要 3 步",
      "",
      "1. **保持「即時預覽」**：切到即時預覽模式（別停在原始碼模式），記錄會自動摺疊成表格，版面清爽很多。",
      "2. **不用每天手動整理**：AI 記錄會自動歸位到「正在做／還要做／已完成」；偶爾覺得亂，再點日記頂部「整理版面」（或按 `⌃⌥L` / `Ctrl+Alt+L`）。",
      "3. **日記變長就點「歸檔已完成」**：把已結束的 AI 任務一鍵移進歸檔筆記，主日記保持乾淨。",
      "",
      "> [!tip] 只用 Claude 和 DeepSeek 怎麼配合？",
      "> 平常 90% 的單個問題根本不用進工作台分角色，直接在任務行尾點紙飛機就夠了。真要配合也很簡單：**Claude** 負責想方案／寫核心內容／把關，**DeepSeek** 負責快問／查資料／初稿與複核。提醒：純網頁版聊天暫無法自動讀取，需搭配本機用戶端或 CLI（如 Claude Code、DeepSeek Harness）。",
      "",
      "## 3. 迷你練習（點開或切換檢視試試）",
      "",
      `- DONE 🤖 練習記錄 · 表格檢視 ^${STARTER_RECORD_KEY}`,
      "  - ❓ 第1輪：我平時需要自己整理外掛資料夾嗎？",
      "  - 💬 第1輪：不用，只看今日日記和右側欄就好。",
      "  - ⏱ 練習占位（不計入真實統計）",
      "",
      "---",
      "",
      "想看完整互動沙箱與最新進階功能，隨時可在指令面板搜尋 **打開 1.10.0 新功能示例筆記**。",
      "",
    ].join("\n");
  }

  return [
    "# Agent Deck · 3 分钟上手指南",
    "",
    "> [!info] 平时只要看两个地方",
    "> 日常使用只需要看 **今日日记** 和 **右侧的 Agent Deck 面板**。开着 Obsidian 照常和你的 AI 工具对话，它会自动把进度与结论记回来。",
    "",
    `## 1. \`${paths.root}\` 文件夹里是什么？（不用手动分类）`,
    "",
    "可以把这个文件夹当成插件的后台抽屉，平时不需要自己整理分类；不想要的旧文件删掉也不会影响日记。",
    "",
    "| 文件夹 | 放什么 | 需要手动管吗？ |",
    "| --- | --- | --- |",
    `| \`${paths.archiveDir}/\` | 已完成任务（\`已完成任务.md\`）、长回答与会话归档（\`对话/\`）、总结（\`工作日志/\`）与导出（\`导出/\`） | 想翻历史完成项时看 |`,
    `| \`${paths.memoryDir}/\` | 可选的私有长期记忆；对外共享记忆独立存放于 \`${paths.sharedDir}/\` | 偶尔回顾与修正 |`,
    `| \`${paths.draftsDir}/\`、\`${paths.tasksDir}/\` | 仅在你先写草稿或创建独立任务卡时生成 | 只有改草稿时才需要看 |`,
    "",
    "**记录留下来有什么用？** ① 跨天找回以前的结论，不用翻聊天记录；② 下次派活自动带上背景；③ 需要时可沉淀为长期记忆。",
    "",
    "## 2. 每天只要 3 步",
    "",
    "1. **保持「实时预览」**：切到实时预览模式（别停在源码模式），记录会自动折叠成表格，版面清爽很多。",
    "2. **不用每天手动整理**：AI 记录会自动归位到「正在做 / 还要做 / 已完成」；偶尔觉得乱，再点日记顶部「整理版面」（或按 `⌃⌥L` / `Ctrl+Alt+L`）。",
    "3. **日记变长就点「归档已完成」**：把已结束的 AI 任务一键移进归档笔记，主日记保持干净。",
    "",
    "> [!tip] 只用 Claude 和 DeepSeek 怎么配合？",
    "> 平常 90% 的单个问题根本不用进工作台分角色，直接在任务行尾点纸飞机就够了。真要配合也很简单：**Claude** 负责想方案 / 写核心内容 / 把关，**DeepSeek** 负责快问 / 查资料 / 初稿与复核。提醒：纯网页版聊天暂无法自动读取，需搭配本机客户端或 CLI（如 Claude Code、DeepSeek Harness）。",
    "",
    "## 3. 迷你练习（点开或切换视图试试）",
    "",
    `- DONE 🤖 练习记录 · 表格视图 ^${STARTER_RECORD_KEY}`,
    "  - ❓ 第1轮：我平时需要自己整理插件文件夹吗？",
    "  - 💬 第1轮：不用，只看今日日记和右侧栏就好。",
    "  - ⏱ 练习占位（不计入真实统计）",
    "",
    "---",
    "",
    "想看完整互动沙箱与最新进阶功能，随时可在命令面板搜索 **打开 1.10.0 新功能示例笔记**。",
    "",
  ].join("\n");
}
