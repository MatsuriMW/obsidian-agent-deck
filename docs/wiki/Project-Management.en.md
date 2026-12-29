[中文](Project-Management) ｜ **English**

# Project Management: Local Folders, Project Notes & Cross-Note Task Board

> **Local folders, Vault notes, and daily journals together as the source of truth**: Without proprietary task databases or separate sync tools, unify your local code/work directories, Vault project notes and review logs, daily journals, and live AI sessions into one editable Markdown project workflow.

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/sidebar-project-task-board.webp" width="760" alt="Sidebar Projects tab with the highlighted Project Task Board button">
</p>

## 1. Overview: Three Entry Points & How They Work Together

Agent Deck's project management centers on three complementary entry points with clear boundaries:

| Entry Point | What It Owns | Key Boundary |
| --- | --- | --- |
| **Sidebar Projects Tab (`Overview \| Projects`)** | Organizing local folders (pin, A/B/C priority, manual drag reorder, remarks, hide/restore), binding/opening a Vault project note, opening the Project Task Board, and toggling `AGENTS.local.md` symlink injection for Codex / DeepSeek Harness | Manually adding a folder via **Add project folder** here only tracks it in the Projects view; it does **not** alter delegation directory routing |
| **Settings → Delegation → Routing and sending rules → Project folders** | Registering `Project Name ↔ Local Folder` mappings so note delegations automatically resolve the target working directory and optional session mirroring knows which project note matches | Only folders registered here participate in automatic directory routing and **Auto-mirror external sessions to matching project note** |
| **Cross-Note Project Task Board** | Live 6-view projection (**Decisions / In Progress / Dispatch / Agents / Board / All**, plus **Time Estimates** via `…`) unifying registered folders, `type: project` notes, subfolder logs, and daily journals, paired with an Attention Ruler and two-way Project Rules sync | Indexed in memory on demand only when the board is open; never writes duplicate task copies or creates an external database |

## 2. Sidebar Projects View: Adding & Organizing Local Folders

Switch the top bar in the Agent Deck sidebar to **Projects** (**Overview | Projects**) to browse sessions and persistent workspaces by folder.

### Three Ways Local Folders Enter the Projects View

1. **Automatic discovery from sessions**: Local and remote SSH sessions are grouped by workspace root automatically (including single-session projects; linked Git worktrees normalize to their main repository root).
2. **Manual local folder addition**: Click **Add project folder** (folder-plus icon) in the Projects header, enter a local path or pick one via **Browse…**. Manually added (and pinned) folders remain visible even when they have `0` sessions in the selected `7d / 30d / 120d` window.
3. **One-click addition straight from daily journals**: Open any daily journal (in either Editing or Reading View). Whenever local sessions from that day ran in folders not yet added or registered, the journal header bar automatically displays **Project folders not yet added** with `+ <ProjectName>` buttons:
   - Click any `+ <ProjectName>` button to pre-fill that local folder path; confirming adds it immediately to the sidebar Projects view and refreshes the header strip.
   - Already-registered folders (and their subfolders), hidden projects, remote SSH sessions, and child executions are skipped automatically.
   - These buttons are view-only controls and are **never written into your note text**.

### Organizing Projects & Row Quick Actions

- **Pinning**: Use **More project actions → Pin project** to keep key projects pinned at the top even with zero recent sessions.
- **A / B / C Priority**: Set **Priority A / B / C** or **No priority** under **More project actions → Set priority**. Pinned projects come first, followed by unpinned projects; within each section, items sort by `A → B → C → none`, then by latest activity.
- **Manual reordering**: Drag the handle on the left of a project row (or use **Move up / Move down** in the More menu) to reorder within the same priority group; click **Restore recent activity order** anytime to reset.
- **Remarks**: Add a short note via **More project actions → Add remark / Edit remark** shown directly beneath the project title.
- **Hide & restore**: Choose **More project actions → Remove from Projects** to hide a row, and click the undo icon (**Restore removed projects**) in the Projects header to bring hidden folders back.
- **Row quick actions**: Each project row provides direct buttons for **Open project task board** (kanban icon), **Link project note / Open project note** (file icon), **Continue latest session** (when supported by that agent), and **More project actions** (remark, pin, priority, reorder, **Project note symlink…**, **Change linked note**, **Open local folder**, **Mirror today's sessions into project note**, **Stop active tasks in this project**, and **Remove from Projects**).

## 3. Linking a Project Note & Reversible Symlink Context for Codex / DeepSeek Harness

### Link Any Vault Markdown Note as a Project Note

Click the note icon on a project row (**Link project note**, or **Change linked note** in the More menu) to fuzzy-search your Vault (notes matching the project name rank first). You can link a top-level project hub note, a dated review log, or any living reference note; once linked, clicking the note icon opens it directly.

### Automatic Context Injection via Reversible Symlink (Local Projects)

When linking a trusted note to a local project, the confirmation modal checks **Load project note automatically (Codex / DeepSeek Harness)** by default (uncheck it to save only the Obsidian binding without touching the project directory). When confirmed, Agent Deck performs two reversible operations in the local project root:

1. Creates an `AGENTS.local.md` symlink pointing directly to the original Markdown note in your Vault (editing through the symlink modifies the original note).
2. Appends a single managed reading prompt block to `AGENTS.md` (creating `AGENTS.md` if absent, or appending losslessly while preserving existing rules, UTF-8 BOM, and line endings) instructing the agent to treat `AGENTS.local.md` as **read-only reference data** before answering.

**How each client uses it**:
- **DeepSeek Harness** loads `AGENTS.local.md` directly into its project instructions context at startup.
- **Codex** follows the reading prompt in `AGENTS.md` to read `AGENTS.local.md` on demand.
- Start a **new session** in the project folder for changes to take effect. Only the single linked note is exposed—other board files are not copied, and reads do not pass through MCP filters.

**One-click removal & safety guardrails**:
- Toggle on or off anytime via **More project actions → Project note symlink…**. Removal verifies the symlink target and deletes `AGENTS.local.md` plus only the managed prompt block from `AGENTS.md` (deleting `AGENTS.md` only if Agent Deck created it and nothing else remains; otherwise leaving all other rules and your original Vault note untouched).
- To avoid clobbering existing rules, Agent Deck refuses to write when:
  - the note is outside the Vault, inside a hidden/excluded folder, or marked `private: true` (remote projects also omit this action);
  - the project root contains `AGENTS.override.md`, `CLAUDE.local.md`, or an existing `CLAUDE.md` when `AGENTS.md` is absent (so creating `AGENTS.md` will not shadow fallback instructions);
  - a conflicting non-managed `AGENTS.local.md` exists or the managed prompt block in `AGENTS.md` was hand-edited.
- **Important reminders**: Link **trusted notes only**; **keep `AGENTS.local.md` out of Git** (add it to `.gitignore` or `.git/info/exclude`); remove the symlink before making the note `private: true`, moving it, or changing the binding; on Windows, creating symlinks may require enabling Developer Mode.

## 4. Tracking Daily Journals and Vault Notes/Logs as Project Notes

Agent Deck brings tasks across top-level project notes, subfolder review logs, daily journals, and standalone Vault notes into one place—without forcing you to dump every daily log into your main project file.

### Layer 1: Lightweight Top-Level Project Notes (`type: project`)

Add `type: project` to the YAML frontmatter of any project hub note in your Vault (or create a note matching a folder registered in **Settings → Delegation → Routing and sending rules → Project folders**):

```yaml
---
type: project
project-name: MemoryOS        # Optional; defaults to note filename
project-folder: ~/work/memory # Optional; local working directory (cwd also works)
log-folder: Logs              # Optional; subfolder for dated logs (relative to note dir, or / for vault-relative)
project-dir: true             # Optional; explicitly treat the note's folder as an exclusive project folder
---
```

Keeping the top-level project page focused on goals, architecture, and `## Log Index` avoids daily log clutter. During delegation, AI runners follow entry maps to read linked sub-notes on demand instead of stuffing raw history into every prompt.

### Layer 2: Vault Project Subfolders & `log-folder` Review Notes (No Per-File Tags Needed)

Organize project logs inside your Vault and let Agent Deck attribute them automatically:

- **Exclusive project folders**: If a project note sits inside a matching exclusive folder (e.g. `MemoryOS/MemoryOS.md` with no other project notes inside, or with `project-dir: true`), all notes inside that folder and its subfolders belong to that project automatically.
- **Explicit `log-folder`**: Even when multiple project notes live side by side in a shared directory (such as `Projects/Alpha.md` and `Projects/Beta.md`), setting `log-folder: Alpha-Logs` on `Alpha.md` automatically claims everything inside `Projects/Alpha-Logs/` while keeping sibling notes strictly isolated.
- **Explicit wikilinks still win**: Writing `[[Beta]]` on a task inside Alpha's log folder overrides folder inheritance and routes that specific task to Beta.
- **One-click「New log note」& clickable log strip**: Click **New log note** in the board toolbar to create `YYYY-MM-DD Review.md` inside the project's log folder (pre-filled with `project:`, `date:`, and `Conclusions & Status / Next Tasks / Key Notes`), open it immediately, and idempotently append a link under `## Log Index` in the top-level project note. The **Project logs (N)** chip strip in the board header lets you jump straight to recent logs.

### Layer 3: Tracking Daily Journals (Past, Today & Future) & Other Vault Notes

Tasks in any daily journal—historical, today's, or future—or in any other Vault note are automatically picked up through four mechanisms:

1. **Wikilink inheritance (task, parent bullet, or heading)**: Include `[[Project]]` on a task line, parent bullet, or ancestor heading (for example `## [[Agent Deck]]` or `- TODO [[Agent Deck]] Add tests`). Enabling **Wrap project prefix in `[[Wiki]]` link** under **Settings → Recording → More settings → Record formatting rules** (or **More → Wrap auto-log projects in `[[Wiki]]`** in the journal bar) formats new auto-logged entries as `[[Project]] -> Task name` and lets you backfill past journals in one click.
2. **Frontmatter default ownership**: Add `project: Alpha` (also supports `project-name` and `project-note`, single value or list) or `project-folder` / `cwd` to any Vault note or standalone dated note to attribute all tasks inside it by default.
3. **Mirror embed deduplication**: Embedding `- ![[ProjectNote#^blockId]]` or `- ![[2026-12-10#^blockId]]` merges into a **single card** anchored to the source note and block ID—never duplicated, and status changes write straight back to the source file.
4. **Bound sessions & recent journal window**: The board scans the latest **60** daily journals plus any older historical or future dated notes connected via wikilinks or backlinks, as well as tasks bound to the project's working directory (explicit Markdown links always take precedence over runtime directory inference).

### Layer 4: Unbound External Sessions

Keep **Include external sessions** checked in the board filter bar (enabled by default) to include client sessions belonging to the project's folder or name even if they have not been written or bound to a Markdown task yet. Already-bound sessions are deduplicated automatically, and external session cards open the full read-only transcript on click.

## 5. Cross-Note Project Task Board (6 Views × Attention Ruler × Synced Sidebar)

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/project-task-board-overview.webp" width="860" alt="Cross-note Project Task Board alongside the synced single-project charcoal sidebar">
</p>

- **Three ways to open & automatic sidebar lock**: Click the **kanban** button on any row in the sidebar **Projects** tab, click **Project task board** inside an in-place Fractal Board, or run **Open project task board** from the Command Palette (defaults to the active note). While a Project Task Board is open, the sidebar **Projects** tab locks cleanly onto that single active project using the low-noise charcoal palette and hides the duplicate Attention Ruler; the header **Select project** menu stays synced with sidebar folders.
- **6 primary views & persistent reorderable columns**: Switch across **Decisions / In Progress / Dispatch / Agents / Board / All** (**All** provides the vertical column-grouped list view; **Time Estimates**, **Reset board column order**, and **Reset ruler manual order** live in the `…` overflow menu). Column headers in both **Board** and **All** views drag directly to reorder and persist in settings.
- **Attention Ruler & Pin Dock**:

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-guide.webp" width="840" alt="Attention Ruler guide: semantic colors, shingle depth, 1:1 column alignment, and Pin Dock">
</p>

  - **Unified semantic colors & shingle depth**: Bar colors share the exact hex palette used for Logseq task keywords (`FAILED`, `NEEDOK`, `DOING`, `PAUSED`, `DONE`, etc.); height scales with attention urgency and dwell time, and stacked shingles convey multi-turn depth.
  - **1:1 column alignment & jump-to-top navigation**: In **Board** and **All** views, ruler segments follow your current column order 1:1; in **Decisions / In Progress / Dispatch**, they focus on that queue. Hover previews stay clamped within the viewport; clicking any bar or **Pin Dock** chip (up to 5 pins) expands hidden pages/accordions, falls back across views or sidebar if needed, and scrolls the card strictly flush with the top edge of its container.
  - **Time-Axis mode & 4-layer filtering (v1.29.0)**: Toggle **Order / Time Axis** (`7d / 30d / 90d / All`) to space bars by real calendar dates with weekend shading and month ticks. Toggle **Tasks / Sessions / `/btw` / Memories** independently, while undated items stay honestly grouped inside the right-hand **Undated** chip drawer.
  - **Dual-mode live search projection & stepping (v1.29.0)**: Typing a keyword highlights matching bars and dims non-matches in both **Time Axis** and **Order** modes, with amber hit dots and `i / N matches < >` stepping straight into matching cards, `/btw` items, and memories.

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-time-axis.webp" width="840" alt="Attention Ruler Time-Axis mode: 7d/30d/90d/All range selector, 4 layer toggles, and Undated drawer chip">
</p>

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-search-projection.webp" width="840" alt="Dual-mode live search projection across Time-Axis and Order modes with hit stepping">
</p>

- **Two-way Project Rules (`AGENTS.md` / `CLAUDE.md`) & 4-source references**:

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/project-board-features.webp" width="860" alt="Split-pane Focus Review, two-way Project Rules sync, and card safe-triangle context menu">
</p>

  - Click **Project rules** in the header (or **Edit project rules** from a sidebar project menu) to edit `AGENTS.md` / `CLAUDE.md` in either **Structured** (Goals / Non-Goals) or **Raw** mode with lossless write-back and external modification conflict detection; plain rule files without Goals/Non-Goals headings automatically generate a clean summary instead of touching your headings.
  - Attach references across all 4 sources: **+ Reference note** (Vault note), **+ Local file** (external file outside Vault), **+ Vault folder**, and **+ Local folder**.
- **Safe-triangle card context menu & clean overflow-free layout**: Cards keep task keywords (`TODO` / `DOING` / `TOREVIEW` / `NEEDOK` / `PAUSED` / `DONE` and Obsidian Tasks custom checkboxes) separate from live AI session badges. Right-click menus obey safe-triangle hover behavior across all submenus, placing **Change task status** first (`TODO → DOING → PAUSED → DONE → CANCELLED → FAILED → SUSPENDED → LATER → WAITING`), followed by priority, time estimates (`~30m`), title editing, importance, multi-select, pinning, **Focus Review / Zoom In**, **View session transcript** (kept in the right-click menu to avoid cramped inline button overflow), **Grill-me**, and **AI Expand / Articulate**.
- **Magnifying-glass 3-level Density Dock**: Anchored at the bottom-left (`Brief / Details / Technical`, shortcuts `1 / 2 / 3`), switchable between global scope and single-card inspection.
- **Sticky quick `+ TODO` with 3-way unbound routing & safe write-back**: Pressing Enter in the sticky input writes straight to a bound project note, or opens a 3-choice prompt (**Bind existing note / Create project note / Add to today's journal**) when unbound. Cross-column card drags and status changes serialize safely into canonical Markdown notes.
- **Privacy & exclusion boundaries**: Strictly excludes `private: true` notes, excluded directories, Templates / Templater folders, generated `Agent Deck/` directories (`派发`, `Answers`, `交接`, `工作日志`, `locales`, `记忆`, `共享记忆`), and AI auto-log subtrees (real planned tasks and `Agent Deck/done/` archives remain included). Warns if any note could not be read.

## 6. Bidirectional Mirroring, Journal Project Grouping & Live Continuation Progress

- **Project note → today's journal (mirror only by default)**: Under **Settings → Delegation → Routing and sending rules → More settings → Non-daily note dispatches in daily note**, the 3-way selector defaults to **Mirror only (default)** (alongside **Write full entry** and **Do not write**), inserting `- ![[ProjectNote#^blockId]]` into today's journal AI section without duplicating the full entry.
- **Daily journal / external sessions → project note (off by default)**: To keep top-level project notes clean instead of accumulating daily logs automatically, **Auto-mirror external sessions to matching project note** defaults to off. Enable it in Settings when desired, or run **More project actions → Mirror today's sessions into project note** on demand (requires registering the project folder in Settings → Delegation → Project folders).
- **Background sync for closed project notes**: Even when a project note is not open in a tab, Agent Deck keeps syncing external follow-up turns and long answers (`> 500` chars routed to `Agent Deck/Answers/`).
- **Daily journal sort order & Group by project**: Both the daily journal header bar (Editing and Reading View) and the sidebar Overview let you pick **Journal sort order** (**Default order (status and turns)** / **Time: newest first** / **Time: oldest first**) and toggle **Group by project**. When enabled, tidying inserts `### <Project>` subheadings inside each status section while keeping nested task trees intact; turning it off and tidying removes those temporary headings cleanly.
- **Live progress on today's cross-day continuations**: When you resume a session started on a previous day, today's `- 📎 Continued [[<start-day>#^blockId|Task]]` reference renders a read-only live progress badge (current round, running/waiting state, current step, and token count). Clicking opens the session directly without mutating historical journals or triggering duplicate task writes.

## 7. Codex Desktop Moved-Project Sync & Review Dashboard

- **Codex threads follow desktop project moves**: When you move a local thread to another project in Codex Desktop (or unassign it), the next scan updates project attribution across the sidebar Projects view, Collaboration Review usage stats, auto-journal project prefixes, and the Project Task Board (including multi-root Codex projects). Unassigning falls back to the original directory while preserving original launch `cwd`, hand-edited titles, and explicit `[[Project]]` links.
- **Collapsible Collaboration Review & top-N tables**: Each Collaboration Review Dashboard section can be collapsed independently with persisted state; the Projects table shows the top 10 projects and the Models table shows the top 5 models by default with a one-click **Show all / Collapse** toggle.
