> **This project is still in an early stage and iterating rapidly, so there may be bugs or rough edges in the experience. Feedback and contributions are very welcome — feel free to open an [Issue](https://github.com/MatsuriMW/obsidian-agent-deck/issues) or [PR](https://github.com/MatsuriMW/obsidian-agent-deck/pulls), share feedback in the [Community](#community), or email me at [matsuriismywaifu@gmail.com](mailto:matsuriismywaifu@gmail.com).**

<div align="center">

<img src="assets/hero-banner.en.svg" width="100%" alt="Agent Deck — Markdown-first multi-client AI control deck and long-term memory loop" />

<br />

**English** · [简体中文](README.zh-CN.md)

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3b82f6.svg)](LICENSE)
[![CI](https://github.com/MatsuriMW/obsidian-agent-deck/actions/workflows/ci.yml/badge.svg)](https://github.com/MatsuriMW/obsidian-agent-deck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/MatsuriMW/obsidian-agent-deck?color=ef5b5b&label=release)](https://github.com/MatsuriMW/obsidian-agent-deck/releases)

[**Install**](#install) · [Wiki](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Home.en) · [Roadmap](https://matsuri.site/portfolio/journal-workflow/#wishlist) · [Changelog](CHANGELOG.md) · [Community](#community) · [Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions)

</div>

<p align="center">
  <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.2.1/agent-deck-demo-4k60.mp4"><img src="assets/demo.gif" width="800" alt="Agent Deck demo: drag a session onto a journal task to bind it, drag a task onto an agent to delegate, status and results are written back"></a>
</p>

<p align="center">25-second demo · click for the <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.2.1/agent-deck-demo-4k60.mp4">4K60 version</a> · China mirror: <a href="https://matsuri.site/demo/agent-deck/">matsuri.site/demo/agent-deck</a></p>

Agent Deck brings AI sessions scattered across local clients into Obsidian — delivering **the best multi-agent collaboration workbench you can experience in Obsidian** while keeping **Markdown, outlines, and daily journals as the single source of truth**:
- **Multi-client command & collaboration workbench**: stay synchronized across the sidebar **Projects** tab and the **6-view cross-note Project Task Board** (**Decisions / In Progress / Dispatch / Agents / Board / All**, plus **Time Estimates** via the overflow menu); opening a board locks the charcoal sidebar to that active project and hides the duplicate ruler automatically. Pairs a dual-mode **Attention Ruler** (**Status** 1:1 column order or equal-time **Timeline** with `7d / 30d / 90d / All` windows, 4 layer toggles for **Tasks / Sessions / `/btw` / Memories**, honest undated pill, Pin Dock, edge-clamped hover preview, and click-to-jump alignment) with **dual-mode live search projection** (`/` shortcut, IME-safe, `Enter`/`Shift+Enter` hit stepping). Includes a 3-level Density Dock, two-way **Project Rules (`AGENTS.md` / `CLAUDE.md`) sync**, 4-source references, Markdown cards with safe-triangle right-click menus, Focus Review / Grill-me / AI Expand, and sticky quick-add TODO; delegate straight from task lines in notes or journals, write progress, duration, tokens, and conclusions back in place, and flip any block between outline, table, cards, timeline, and in-place fractal boards.
- **Broad mainstream model support**: works across **Claude, GPT / Codex, Gemini, DeepSeek, Qwen, MiniMax, Kimi, Doubao, Grok** and local Ollama via native clients, custom ACP CLIs, and OpenAI-compatible APIs — with unified cross-client usage and project effort analytics.
- **First-class Chinese Agent ecosystem tracking**: alongside global tools, Agent Deck ships dedicated local session tracking (and delegation where supported) for Chinese agent clients & creative suites including **DeepSeek Harness, MiniMax Code (`mcode`), QwenWork (千问办公), Qoder, WorkBuddy (China edition), Kimi Code, Doubao Work (豆包工作), TeleAgent (星辰超级智能体), Trae (Trae CN / Global), and ChatCut**, with more on the way.
- **Closed-loop long-term memory**: session logs, dispatch snapshots, skill cards and **Dreaming long-term memories** all live as plain Markdown in your vault — editable, reviewable, traceable back to source lines, and automatically injected into future delegations.

> **Stage 1 Goal (Milestone 1)**: Become an effective **AI context provider** — turning your notes, daily journals, project tasks, and distilled long-term memories into relevant, low-noise, reviewable, and traceable context for every connected AI agent.

## Vision

The goal of redesigning the harness is to continuously gather users’ conversations and work records from different agent clients and turn them into reusable context to support [time management](https://github.com/MatsuriMW/nautilus-spiral), [build long-term memory](https://github.com/MatsuriMW/obsidian-agent-deck), and [help people learn from their work](https://github.com/MatsuriMW/card-walk). The resulting context layer keeps supporting future work.

## Contents

- [0. At a glance](#0-at-a-glance)
- [1. Multi-agent session tracking](#1-multi-agent-session-tracking)
- [2. Delegate from your notes](#2-delegate-from-your-notes)
- [3. Project management, workbench and in-place board](#3-project-management-workbench-and-in-place-board)
- [4. Journal, tidy and archive](#4-journal-tidy-and-archive)
- [How to Work with AI Auto-Logged Records in Agent Deck](#how-to-work-with-ai-auto-logged-records-in-agent-deck)
- [5. Collaboration Dashboard & security replay](#5-collaboration-dashboard--security-replay)
- [6. Notes as context](#6-notes-as-context)
- [7. Menu bar, Dreaming & languages](#7-menu-bar-dreaming--languages)
- [Agent support, requirements & limits](#agent-support-requirements--limits)
- [Install](#install)
- [Community](#community)
- [Privacy and license](#privacy-and-license)

## Features

### 0. At a glance

Watch every agent in the sidebar, delegate from your notes, and flip one AI record between four views; the board and the dashboard then show the output.

<p align="center">
  <img src="assets/shadow/ai-record-views.en.webp" width="880" alt="One AI record in four views: outline, table, cards and timeline">
</p>
<p align="center"><b>Four record views</b>: switch per block without rewriting the underlying Markdown.</p>

<p align="center">
  <img src="assets/shadow/fractal-board-and-sidebar.en.png" width="840" alt="In-place fractal board next to the sidebar: the same outline, switched into a grouped board">
</p>
<p align="center"><b>In-place board</b>: the same Markdown toggles between outline and board; drag a card to change its status.</p>

<p align="center">
  <img src="assets/shadow/dashboard-overview.en.png" width="840" alt="Collaboration review dashboard: token heatmap, daily rhythm, agent and model distribution, project effort">
</p>
<p align="center"><b>Collaboration review</b>: how much you used each day, on which project, and which agent was busiest.</p>

### 1. Multi-agent session tracking

- **22 built-in local agents + Custom ACP & Custom Tracking Sources**: Claude Code, Codex, WorkBuddy, DeepSeek Harness, Antigravity, OpenCode, Qoder, Hermes Agent, MiniMax Code, QwenWork (千问办公), TeleAgent (星辰超级智能体), Cursor, Trae, Grok Bot, T3 Code, Cindy, Orca, Muse, Kimi Code, Doubao Work (豆包工作), Gemini CLI, ChatCut, plus any ACP-compatible CLI for delegation (such as Kiro, Mistral Vibe, etc.) and **Custom Tracking Sources** (1-click **Scan & Discover** across deeper home/app/`~/.config` folders for forked Claude/`Claude-3p`, WorkBuddy AI, QwenWork/OpenCode, Codex, **Pi / OpenClaw nested JSONL** such as Pi/Multica/AutoClaw/Hanako, DeepSeek CLI, multi-session JSONL, `.jsonl.zst` logs, Hook passthrough, and generic JSONL streams with in-app read-only replay).
- **Remote SSH server tracking (read-only)**: reuses your local `~/.ssh/config` and `ssh-agent` for passwordless incremental sync across **8 remote CLIs** (**Claude Code, Codex, OpenCode, Antigravity, Gemini CLI, Hermes, Kimi CLI, DeepSeek Harness / DSH**; OpenCode and Hermes use remote `sqlite3 .backup` WAL-safe snapshots), caching locally under `~/.agent-deck/remote-cache/`; filter by host in the sidebar, keep identically named projects separated as `<Host>:<Project>`, and inspect or archive full transcripts in the read-only viewer.
- **See Now by project & Overview | Projects switch**: the sidebar **Now** groups active sessions by workspace project (or switch to status or a flat list). Switch the top bar to **Projects** (**Overview | Projects**) to organize local folders with pinning, `A/B/C` priority, drag reordering, remarks, manual `0`-session folders, one-click additions from daily notes, and automatic attribution updates when Codex Desktop threads move between projects. Bare-mirror (`*.git/worktrees`) and temporary agent worktrees fold automatically into their main project without polluting project registration or dispatch roots. Recent sessions can be filtered to 7 / 30 / 120 days and stacked by agent or project. Behavior-driven adaptive sidebar onboarding guides next real steps and auto-adopts pure templates instead of static banners.
- **States at a glance**: running, waiting for a reply, needs confirmation, limit reached, paused, error and done; subagent sessions are indented under their parent, and clicking a card switches back to that client or terminal tab.
- **`/btw` side-question isolation & transcript drawer**: detects literal `/btw` prompts, Claude XML / sidechain / `<local-command-stdout>` / subagent answers, DSH side-questions, and Antigravity forked side-Q&A (via `parent_references`), isolates pure side-Q&A from main session lists, auto-journaling, sync and LLM title queues without dropping token/duration totals, and surfaces attached side questions inside a collapsible drawer in the session transcript viewer.
- **Native session titles & zero-dependency SQLite reads**: syncs native client titles and local renames cleanly across clients (never overwritten by prompt snippets or placeholder strings), and reads local SQLite stores via Obsidian's built-in `node:sqlite` with no separate `sqlite3` install needed on macOS or Windows.
- **Primaries and search**: mark up to three agents as primary (full history; the rest only read today), and search every scanned session by title, project, model or body text.

### 2. Delegate from your notes

- **Three ways to delegate**: click the paper-plane at the end of the paragraph under the cursor (task line, `💬` write-back log or plain paragraph), drag a note item onto an agent card in the sidebar, or type `@` in the task line to pick an agent and `/` to pick a model and reasoning effort.
- **Preview before sending**: preview the body and child blocks, switch the project folder, and choose the work mode and permissions for this run; delegating from a subtask carries the parent chain and related note excerpts automatically.
- **Follow up in the note**: when an agent asks a question, a `❓` line appears under the task and lands in the sidebar Reply inbox; writing `✍️ Answer: …` by hand sends it back without leaving the note.
- **Bind by dragging**: drop a session card (or an existing AI record's row-end drag handle in the editor) onto a task line to **nest it as an indented child block** without altering the parent's text or time range; hold `⌥` (`Alt`) for 1:1 direct binding/merging, or drop on an empty line to create a new task. Background jobs show one progress line under the parent block with cancel and retry.

### 3. Project management, workbench and in-place board

<p align="center">
  <img src="assets/shadow/sidebar-project-task-board.webp" width="760" alt="Sidebar Overview | Projects view with the highlighted Project Task Board button">
</p>

<p align="center">
  <img src="assets/shadow/project-task-board-overview.webp" width="880" alt="Cross-note Project Task Board alongside the synced single-project charcoal sidebar">
</p>
<p align="center"><b>Project Task Board × Synced Sidebar</b>: fixed left project switcher, 6 primary views, drag-reorderable persistent columns, and automatic single-project sidebar focus.</p>

<p align="center">
  <img src="assets/shadow/attention-ruler-guide.webp" width="840" alt="Attention Ruler guide: semantic status colors, shingle depth, 1:1 column alignment, hover preview, and Pin Dock">
</p>
<p align="center"><b>Attention Ruler & Pin Dock</b>: shared semantic colors aligned with Logseq task keywords, edge-clamped hover previews, and click-to-jump top-aligned card highlighting.</p>

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-time-axis.webp" width="840" alt="Attention Ruler Time-Axis mode: 7d/30d/90d/All range selector, 4 layer toggles, and Undated drawer chip">
</p>
<p align="center"><b>Time-Axis Mode (v1.29.0)</b>: plots items on an equal-spaced calendar axis alongside Order mode, with <code>7d / 30d / 90d / All</code>, independent <code>Tasks / Sessions / /btw / Memories</code> layers, and an honest Undated drawer.</p>

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-search-projection.webp" width="840" alt="Dual-mode live search projection across Time-Axis and Order modes with hit stepping">
</p>
<p align="center"><b>Dual-Mode Live Search Projection (v1.29.0)</b>: highlights hits in place while dimming non-matches across both Time-Axis and Order modes, with amber hit dots and <code>&lt; / &gt;</code> stepping into cards, <code>/btw</code>, and memories.</p>

<p align="center">
  <img src="assets/shadow/project-board-features.webp" width="860" alt="Split-pane Focus Review, two-way Project Rules sync (AGENTS.md / CLAUDE.md), and card safe-triangle context menu">
</p>
<p align="center"><b>Workbench Details</b>: split-pane Focus Review (step ruler, timeline, Grill-me / AI Expand), two-way Project Rules sync + 4-source references, and safe-triangle right-click status & session menu.</p>

- **Sidebar Projects view & local folder organization**: Switch the sidebar top bar to **Projects** to unify session-discovered workspaces, manually added local folders (kept visible even with `0` recent sessions), and one-click `+ <Project>` additions straight from daily journal headers (**Project folders not yet added**, without editing note prose). Organize rows with **Pin project**, `A / B / C` priorities, drag-and-drop reordering, remarks, hide/restore, and automatic Codex Desktop re-attribution; the board's **Select project** menu stays synced with sidebar folders, sidebar cards use a low-noise monochrome charcoal theme, and opening the board locks the sidebar view cleanly to that project while hiding the duplicate ruler.
- **Link Vault project notes & reversible symlink injection for Codex / DeepSeek Harness**: Click a project row's note icon to fuzzy-search and bind any Vault Markdown note (project hub, log note, or living reference) for one-click access. For local projects, **Load project note automatically (Codex / DeepSeek Harness)** is checked by default on confirmation (uncheck to save only the Obsidian binding): Agent Deck creates an `AGENTS.local.md` symlink to the original note and appends a reversible reading prompt to `AGENTS.md` (DeepSeek Harness loads it into project instructions; Codex reads it on demand; refuses private/excluded notes and rule conflicts; keep out of Git; toggle off anytime via **More project actions → Project note symlink…**).
- **Cross-note Project Task Board & collaboration workbench**: Switch cleanly across **Decisions / In Progress / Dispatch / Agents / Board / All** (with **Time Estimates**, reset column order, and reset ruler order inside the `…` menu) from any sidebar project row, in-place fractal board, or Command Palette, backed by an 8-way bounded cold-scan pipeline (large local vault cold scans drop from >2 min to <3s). Pairs a sticky top **Attention Ruler** (**Status** 1:1 column order or equal-time **Timeline** with `7d / 30d / 90d / All` windows, weekend/month bands, 4 layer toggles for **Tasks / Sessions / `/btw` / Memories**, honest undated pill that never fabricates `file.stat.mtime`, edge-clamped hover preview, and click-to-jump flush-top alignment), **dual-mode live search** (`/` to focus, IME-safe, `Enter`/`Shift+Enter` hit stepping dimming non-hits in Status mode or lighting clusters across all 4 layers in Timeline mode) & **Pin Dock** (`≤5` pins), a bottom-left magnifying-glass **3-level Density Dock** (**Brief / Details / Technical**, global or single-card scope), **two-way Project Rules sync (`AGENTS.md` / `CLAUDE.md`)** (Structured Goals/Non-Goals + Raw editor with conflict guard) & **4-source references** (Vault note / local file / Vault folder / local folder), **Markdown cards** with safe-triangle **right-click menus** (grouped status submenu, multi-select batch dispatch, **View session transcript**, priority, importance, `~30m` estimate, title edit), **Focus Review / Zoom In** (step ruler, timeline filters, **Grill-me** & **Articulate**), and sticky quick-add TODO (routing unbound projects cleanly to an existing note, new project note, or today's journal) — aggregating `type: project` notes, subfolder logs, daily journals, and external sessions while strictly isolating `private: true`, excluded, template, and generated `Agent Deck/` folders.
- **Bidirectional project note ↔ daily journal mirroring & background sync**: Delegating from a project note or other non-journal note mirrors `- ![[ProjectNote#^blockId]]` into today's journal by default; auto-mirroring external sessions back into top-level project notes is off by default to prevent daily log bloat (opt in under Settings or run **Mirror today's sessions into project note** on demand). Closed project notes continue syncing external follow-up turns and long answers in the background.

> For step-by-step setup of local folders, journal & Vault note tracking rules, and the task board, see the Wiki: [**Project Management Guide**](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Project-Management.en).

- **Readiness-aware squads & Copilot planning**: five built-in squads (full-stack, debugging and refactoring, research and docs, deep report, long-form writing) that skip missing CLIs and rate-limited agents; switch planner models on demand (with automatic JSON repair retry), get pre-flight warnings for shared files in the same batch, and click once to stagger overlapping tasks across stages.
- **Staged waves & Steward synthesis**: split subtasks across **Batch 1 / 2 / 3**—completed batches automatically hand off upstream summaries to the next stage before the Steward agent synthesizes outputs and updates card states (`DONE` / `TOREVIEW`). On quota or provider failures, re-dispatch failed cards with automatic healthy-agent failover, switch Steward and retry from the board, and collapse finished summary strips once reviewed.
- **Steward check-in**: if a collaboration wave produces nothing new for 15 minutes, you get one reminder and the child card is updated.
- **In-place board**: any block with several direct children gets a "Board N" toggle on its line; open it to view that block as a board in the current note, split by status or by group, with card zoom, cross-column drag, bulk status changes, pinning, and queued-batch badges. Interactive in Live Preview and rendered as a clean read-only preview in Reading View.
- **Mirror cards**: reference a task from another note with `![[Note#^block-id]]`; the board shows it as a mirror and status changes write back to the source note.

### 4. Journal, tidy and archive

By default, `Agent Deck/` uses a 3-bucket layout: **`归档/`** (`已完成任务.md`, `对话/`, `工作日志/`, `导出/`), **`记忆/`**, and **`流转/`** (`派发/`, `任务/`, `交接/`), with sibling `共享记忆/` created on demand (maintaining strict private/shared isolation). Legacy folders remain readable; consolidate them in one click via **Settings → Agent Deck → Recording → Consolidate into 3 folders** (**Consolidate now**). To use a custom root folder, enter a vault-relative path such as `Notes/AI` in **Settings → Agent Deck → Recording → Journal and archives → Agent Deck data folder** and select **Switch and move files**. Upgrading alone moves no files, and conflicting names keep both copies while reporting the original paths.

- **Automatic journaling & project links**: sessions are scanned through the day, matched to (or created as) journal task lines, and their status, active time and per-round records are kept in sync; defaults to **child `- ⏱` timing blocks** so handwritten parent estimates and schedules stay untouched for Nautilus Spiral Estimate vs. Actual comparison (legacy leading `HH:MM-HH:MM` remains selectable in Settings); optionally format project prefixes as `[[Project]] -> Task name` (with one-click backfill for past notes), choose brief, standard or detailed records, and save long answers as separate notes with a link.
- **Keyword colours**: task keywords such as `DOING` / `PAUSED` / `TOREVIEW` / `DONE` are coloured and iconified in both editing and reading views, matching Logseq Style Tasks.
- **Titles, progress & folding**: AI titles you edited by hand are never overwritten, explicit inline progress (`25%`, `1/3`, `一半`) is preserved across rewrites and carried into delegations as continuation hints, and older rounds stay folded so the latest conclusion stays visible.
- **Four views & combined task metrics**: switch one record between outline, table, cards and timeline (expanding in **Table view** by default; customize default view and optional progress-bar token icons under **Settings → Recording → Display & maintenance**; interactive in Live Preview, visible as a read-only preview in Reading View), then export the current view to PDF, HTML, Markdown, JSON or CSV. When multiple agents work on the same task, the line-end badge combines deduplicated duration, tokens and session count (hover for per-agent breakdown). Right-click any round in table, cards, timeline or reading view to pin it as a key record, or to hand that round out again to the default agent or a chosen model; right-clicking the paragraph under the cursor in the editor offers the same two delegation entries.
- **Tidy, journal grouping/sorting, live continuation progress & archive**: reorganise the day into "doing / to do / done" in one command; use the daily journal header bar (both Editing and Reading views) or sidebar Overview to switch **Journal sort order** (default / newest first / oldest first), toggle **Group by project**, or add **Project folders not yet added** without altering note text; today's cross-day `- 📎 Continued` lines display live read-only round, state, step, and token progress, and auto-heal duplicate leading `🤖` icons in aliases without overwriting hand-edited titles. Generate Daily / Weekly / Monthly narrative work logs under `Agent Deck/归档/工作日志/` (keeping handwritten notes intact), or archive finished AI tasks by date into a note you choose.
- **Clean Markdown (automatic internal-marker cleanup with 10-minute grace window)**: while a task is active, internal tracking block IDs (`^ad-*` and agent semantic task IDs) and HTML tracking comments (`<!-- ad-turn:... -->`, `<!-- ad-summary:... -->`, `<!-- ad-clock:... -->`, etc.) stay hidden in Editing and Reading views; once a task turns `DONE` (via auto-archive, manual click, or shortcut), Agent Deck keeps a **10-minute grace period** so quick undo or client unarchival resumes cleanly, then **strips those internal machine markers automatically on the next sync/tidy after 10 minutes (or immediately when archiving to a dedicated done note)** while preserving `🔗` links, handwritten text, code blocks, handwritten/`^mem-*`/mirror-referenced IDs, and `<!-- ad-pin -->`. All internal markers are also stripped before external delegation or export, and untouched past-day journals are never silently rewritten at midnight.
- **Works with Nautilus Spiral**: pair it with [Nautilus Spiral](https://github.com/MatsuriMW/nautilus-spiral) so Agent Deck owns the AI writes while Spiral keeps its schedule and progress display.

### How to Work with AI Auto-Logged Records in Agent Deck

<p align="center">
  <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.13.32/ai-record-operations-demo.mp4"><img src="assets/ai-record-operations-demo.gif" width="880" alt="Agent Deck live demo: drag-binding AI records as child blocks, grouping rows with shortcut, progressive nested sub-blocks, folding & pinning key rounds, table and in-place fractal board views, and tidying journal layout"></a>
</p>

<p align="center">60-second live demo (each workflow shown once) · click for the <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.13.32/ai-record-operations-demo.mp4">HD MP4 with music</a></p>

Every AI auto-logged journal entry is plain Markdown, so you can organize, highlight, and re-view it like any outline while background tracking keeps syncing cleanly:

- **Drag-bind (nests as a child block by default)**: create a parent outline item (e.g. `- [[Agent Deck]] 开发`), then drag a sidebar session card or an existing AI record's drag handle onto it. It nests underneath as a child block while leaving the parent's prose and time range untouched; hold `⌥` (`Alt`) to directly 1:1 bind or merge into the target line.
- **Group rows shortcut (`⌘⌥↓` / `Ctrl+Alt+↓`) & progressive nesting**: select multiple AI auto-logged blocks and press `⌘⌥↓` (or right-click **Group rows**) to indent the selection under a fresh parent bullet ready for your project name or wikilink. Repeat inside a group to build multi-level **Project → Sub-topic → AI record** outlines. With multiple blocks selected, right-click or click any status badge to bulk-update statuses in one step.
- **Fold/expand & right-click Pin**: older rounds stay folded by default so only the latest conclusion is shown; click `⋯ More N` / `› Collapse N` to toggle. Right-click any round (in Outline, Table, Cards, Timeline, or Reading View) and pick the top item **Pin as key record (stays visible when folded · Dreaming priority)**—pinned rounds stay visible with a subtle accent highlight even when folded and carry higher priority during Dreaming memory distillation. The same menu also copies conclusions, opens the original session, jumps to the parent task, re-delegates that round to another agent/model, or deletes the round.
- **In-place record views & fractal board**: switch any AI record in place between **Outline / Table / Cards / Timeline** (and export the active view) without touching the underlying Markdown. Any parent or sub-topic holding multiple task children gets a **Board N** toggle to open an in-place fractal Kanban board where dragging cards updates statuses.
- **Tidy journal layout (`⌃⌥L` / `Ctrl+Alt+L`) & lossless safeguards**: press `⌃⌥L` or click **Tidy journal layout** to group scattered top-level AI blocks under **Done / Doing / To do**, ordered by status priority and round count, while keeping your grouped parent trees and nested sub-blocks intact. Click any status keyword to manually lock it, press `⌘⇧D` to mark `DONE` and move to Done, and edit any AI title or prose knowing Agent Deck will never overwrite hand-edited text.

### 5. Collaboration Dashboard & security replay

- **Daily token heatmap** plus **24-hour rhythm and concurrency**: 7 / 30 / 90 days, a year or a custom range; nothing is estimated when data is missing.
- **Agent and model distribution**: who used the most, cache hit rate, average per round.
- **Project & multi-session task effort (collapsible sections & expandable tables)**: sessions are attributed to projects from journal links, titles, and Codex Desktop project moves, correctable by hand, and can be drilled into by date back to the source journal or session; filter metrics by host (local machine, a specific SSH server, or all hosts); each desktop writes its own `usage-devices/<deviceId>.json` shard merged via CRDT deduplication (preferring local logs over SSH remote copies to prevent double-counting); dashboard sections collapse independently, with top-10 projects / top-5 models and a one-click **Show all / Collapse** toggle; tasks spanning multiple sessions show combined tokens and deduplicated active time. No extra model calls.
- **Offline security replay & allowlist guardrails**: replay the last 7 or 30 days of historical tool calls across the 22 built-in clients (including Claude Code, Codex, Antigravity path normalization, DeepSeek Harness, WorkBuddy `function_call`, Kimi Wire, Gemini CLI, ChatCut, and Hermes) and custom tracking sources—while explicitly noting cloud/encrypted clients without local tool logs—into a redacted High / Medium / Low Markdown report (`Agent Deck/安全审计.md`); allowlist entries in the report frontmatter sync directly with live ACP permission guardrails.

### 6. Notes as context

> Everything here rests on one rule: whatever the AI produces or consumes is Markdown, so it lives back in your vault where you can read it, edit it, and see the change immediately.

- **Memory library (one note per memory) & Memory Graph**: each memory is a Markdown file; browse it as a **Base table**, drag it across three states in the **memory board**, review it one by one (confirm / reject), or explore the standalone **Memory Graph** (`Open Memory Graph`) with dual visual themes (**Editorial** / **Observatory**), semantic clusters, verification filters, anti-overlap labels, and jump-to-note.

<p align="center">
  <img src="assets/shadow/memory-base.png" width="900" alt="The memory Base table (All memories): filter by type and state, each row readable and editable">
</p>

- **Memory that is used and traceable**: up to five relevant memories are injected when delegating, each with a link back to the journal, so the agent can check the source; the line a memory came from gets a backlink. The `Memory: health check` command lists entries with no source, pending confirmation or duplicates.
- **Question feed API & cross-device `/btw` sync**: `api.getRecentQuestions()` exposes redacted user prompts and `/btw` side-questions (preserving multiline structure, `parentTitle`, and `/btw` slot reservation) for companion plugins such as [Card Walk](https://github.com/MatsuriMW/card-walk); desktop scans also idempotently sync a redacted, `private: true` `<dream.dir>/_btw-feed.md` note for mobile/offline recall without entering Dream indexing.
- **External Agent Access (MCP / CLI + local full-text search)**: configure **9 external clients** (Claude Code, Codex, Cursor, Antigravity, Claude Desktop, Gemini CLI, OpenCode, DeepSeek Harness Desktop/ACP) in one click under **Settings → Experiments → External Agent Access (MCP / CLI)**, featuring **Memory MCP v2**, **Recall Hook v3** (declarative cross-platform Claude Code hook plus DeepSeek Harness `agent/pre-step` Direct Recall Hook), **Project Glossary** (**Correct project terminology** with reviewable writeback), and **task checkpoints with optimistic-locking CAS and memory deduplication warnings**, backed by the zero-dependency `memory-query` CLI, stdio `memory-mcp` server, and built-in SQLite FTS5 trigram search — strictly excluding `private` notes and AI auto-log subtrees.
- **Dispatch drafts and full context**: `Delegate: write a draft (do not send)` writes the complete payload and attaches it to the task line so you can edit before sending; sending saves a snapshot for later review. The editor's unsaved content is read first, and the parent outline, Q&A, memories and linked notes are included automatically (file-reading CLI/ACP runners use low-noise entry-map paths, frontmatter metadata, and heading TOCs, while desktop copy handoff keeps inline summaries). Too many links keep a path instead of full text, failures are reported instead of skipped, and notes marked `private` are never sent out.
- **Goal → task.md → board**: `Plan: turn this line into task.md` splits one line into steps with acceptance criteria, and the resulting file becomes a board automatically; any note with a checklist can also become a board.
- **Skill cards**: `Skills: refresh skill cards` turns local skills into notes; write `[[Skills/xxx]]` in a task to hand that skill to the agent. Hand-edited cards keep their text when refreshed.
- **Workbench**: `Workbench: refresh overview` writes an index page with boards, memory stats and recent plans.

### 7. Menu bar, Dreaming & languages

- **macOS menu bar**: a menu bar icon and the global shortcut `⌃⌥⌘D` show today's numbers, running and waiting sessions, and jump straight to them; click the top-right **Pin** icon to float the panel on screen.
- **Dreaming long-term memory** (optional, off by default): distils editable long-term memories from the last 14 days of AI auto-logged records (or the full journal on demand), with periodic consolidation, auto-archiving, `.md / .json / .zip` batch import, and one-way shared export.
- **Streamlined 5-tab Settings**: Delegation unifies **Agent configuration** with per-agent collapsible **Available models** drawers, merges non-daily note dispatch into a 3-way segmented control, and shows Steward check-in contextually; Recording turns low-frequency timing knobs into sensible defaults and surfaces API confirmation and SSH sync days only when relevant; Dreaming trims legacy migrations and adapts storage/sync rows to active modes; **External Agent Access (MCP / CLI)** lives cleanly under Experiments; About gathers support links alongside **Community** links with a hover-to-scan Xiaohongshu QR code.
- **Multi-device & Obsidian Sync isolation**: machine-local paths and runtime state (`projectFolders`, CLI paths, available models, runtime caches) stay in local `state.sqlite` v2 (`local_config` table and persistent `device_id`) instead of synced `data.json`; canonical debounced writes and live hot-reload eliminate sync ping-pong, while per-device `usage-devices/` shards merge conflict-free across desktop and mobile.
- **Multi-language UI & update reminders**: built-in Simplified Chinese, Traditional Chinese and English (plus custom locale packs), resolved dynamically at runtime to match Obsidian's language setting with no frozen labels, and zero-lookbehind regexes for iOS < 16.4 Safari compatibility; gentle daily GitHub Releases update check with per-version skip.
- **Keys stay out of the vault**: API keys and custom ACP environment variables support `env:VAR` / `secret:KEY`, and `Export redacted diagnostics` produces a shareable report.

## Agent support, requirements & limits

Agent Deck supports **22 built-in local agents + SSH Remote Servers (8 CLIs, read-only) + Custom ACP CLIs + Custom Tracking Sources**, covering mainstream model families (**Claude, GPT / Codex, Gemini, DeepSeek, Qwen, MiniMax, Kimi, Doubao, Grok**, plus local Ollama) with dedicated tracking for Chinese agent clients (**DeepSeek Harness, MiniMax Code, QwenWork, Qoder, WorkBuddy, Kimi Code, Doubao Work, TeleAgent, Trae, ChatCut**), multi-agent desktop aggregators (**T3 Code, Cindy, Orca**), and **1-click local discovery** for enterprise/internal forks and **Pi / OpenClaw-style** clients.

For the full compatibility matrix, per-client requirements, and known limits, see the Wiki: 👉 [**Supported Agents & Models (Wiki)**](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models.en)

## Install

1. In Obsidian, open Settings → Community plugins → Browse, search for **Agent Deck**, then install and enable it;
2. Or download the latest [GitHub Release](https://github.com/MatsuriMW/obsidian-agent-deck/releases), copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/agent-deck/`, then enable it in the plugin settings.

Full features require Obsidian **1.4.0+** on desktop (macOS / Windows). Tablets and phones (recommended iPadOS 16.4+ / Android WebView 80+) run strictly in a **read & light-management companion mode** — supporting journal record folding, status toggling, boards, `todo4AI`, and memory browsing — while core local scanning, delegation, and MCP/SQLite stay desktop-only (**no device-by-device mobile compatibility guarantee**). Enabling the plugin installs the memory CLI and MCP scripts in your vault (external clients need Node.js to run them). Session tracking prefers the host’s built-in `node:sqlite`. See the [wiki](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models.en) for platform and client requirements.

## Community

Three groups — join whichever you like:

- **Douyin (抖音)**: https://v.douyin.com/group/730667959339
- **Discord** (permanent invite; never expires, unlimited uses): https://discord.gg/hVPpAnChv7
- **Xiaohongshu (小红书) group "agent deck 螺旋日程用户群"**: copy the whole block below and open the Xiaohongshu app (valid until December 17; the group is in Chinese), or hover the Xiaohongshu icon under **Settings → About → Community** to scan its QR code / click for the latest invite at https://matsuri.site/portfolio/journal-workflow/#community:

  ```
  0【全部复制—打开🍠APP】 12月17日截止，"agent deck螺旋日程用户群"欢迎有缘人 CZ3798 :/#s🐂🥭😊😘😏🥒🥭🍟🍟😗🐱🍌
  ```

You can also ask in [GitHub Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) and [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues).

## Privacy and license

- **Local first**: session reading, panel statistics, the Dashboard and the menu bar only read local files and upload nothing. Only when you delegate, tidy, summarise or run Dreaming is the relevant text sent to a model service your local client is signed in to.
- **License**: [AGPL-3.0](LICENSE), see [NOTICE](NOTICE).
- **More**: full changes in [CHANGELOG.md](CHANGELOG.md); developer docs in [docs/](docs/); updates on Twitter [@Matsurimywaifu](https://x.com/Matsurimywaifu).
