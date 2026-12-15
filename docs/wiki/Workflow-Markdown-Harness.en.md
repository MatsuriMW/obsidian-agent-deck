[中文](Workflow-Markdown-Harness) ｜ **English**

# Core Workflow: Markdown as Harness

Agent Deck uses your everyday Markdown outlines and journals to dispatch tasks. Questions, answers, and conclusions go back under the original task. Tables, cards, and boards all read from the same notes.

## Why Markdown is the source of truth

We chose Markdown as the source of truth for tasks, project knowledge, and collaboration records so your context can travel with you when you switch tools. A new agent can build on the sources and work you choose to share. This is the principle behind the Interoperable Context open letter. [Read the open letter](https://interoperable-context.org/letter)

For example, you can give a task to Antigravity first and then hand it to Codex. The task, project notes, and recorded conclusions stay in their original files. You can read and edit those files in a plain text editor. Once configured, Agent Deck's local MCP server lets external agents query the same vault on demand. It is read-only by default and excludes notes marked `private: true`. Tasks can also carry a structured handoff subtree and one-click portable handoff packs so working directories, deliverables, and verification state carry across client switches (see Section 7 below).

> For the end-to-end architecture flowchart (updated for 4-view logs with Table default, daily sort & project grouping, dual-view sidebar, project rules & symlinks, 22 built-in + remote/custom sources, and confirmed memory feedback), see [[Core Architecture & Information Flow|Home.en#core-architecture--information-flow]].

## 1. Notes as Context: What Gets Assembled on Dispatch

When you delegate from any task or subtask (always reading unsaved editor buffers first), Agent Deck automatically assembles:

- **Parent outline chain**: The hierarchy from root heading/task down to the current subtask so the agent understands the bigger picture.
- **Prior Q&A & progress**: Existing `💬` logs, `❓` questions, and `✍️` answers under the same task.
- **Relevant long-term memories & project glossary**: Injects up to 5 project-scoped memories by precision relevance (allowing fewer than 5 or none when relevance is low) plus matching project glossary definitions; supports colloquial symptom matching via `description`/`tags`, attaches source journal links for verification, and strips raw YAML frontmatter when inline-expanding explicit memory wikilinks.
- **Linked notes**: Excerpts from `[[wikilinks]]` referenced in the task (when there are many links, paths are passed for on-demand reading; notes marked `private` are never sent out).
- **Skill cards**: Reference up to 4 `[[技能/xxx]]` cards in a task or draft to preview their excerpts before sending; agents that can read local files also receive the resolved `SKILL.md` path, and edited drafts are preserved when switching to terminal or desktop handoff.

> **Preview before sending**: Run `Delegate: write a draft (do not send)` to materialize the full dispatch payload right under the task line so you can edit it before sending. Actual dispatches also save an immutable snapshot (`Agent Deck/派发/*.md`) for later review.

## 2. Human-in-the-Loop Q&A

- When a background agent ends a turn with a question, a `❓` line is written under the task and surfaced in the sidebar **Reply inbox**.
- Write `✍️ Answer: …` directly in the note or use "Answer and continue" from the task menu to resume the same session without switching back to the external client.

## 3. How to Work with AI Auto-Logged Records in Agent Deck

<p align="center">
  <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.13.32/ai-record-operations-demo.mp4"><img src="https://raw.githubusercontent.com/MatsuriMW/obsidian-agent-deck/main/assets/ai-record-operations-demo.gif" width="880" alt="Agent Deck live demo: drag-binding AI records as child blocks, grouping rows with shortcut, progressive nested sub-blocks, folding & pinning key rounds, table and in-place fractal board views, and tidying journal layout"></a>
</p>

<p align="center">60-second live demo (each workflow shown once) · click for the <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.13.32/ai-record-operations-demo.mp4">HD MP4 with music</a></p>

Every AI auto-logged journal entry is plain Markdown, so you can organize, highlight, and re-view it like any outline while background tracking keeps syncing cleanly:

- **Drag-bind (nests as a child block by default)**: create a parent outline item (e.g. `- [[Agent Deck]] 开发`), then drag a sidebar session card or an existing AI record's drag handle onto it. It nests underneath as a child block while leaving the parent's prose and time range untouched; hold `⌥` (`Alt`) to directly 1:1 bind or merge into the target line.
- **Group rows shortcut (`⌘⌥↓` / `Ctrl+Alt+↓`) & progressive nesting**: select multiple AI auto-logged blocks and press `⌘⌥↓` (or right-click **Group rows**) to indent the selection under a fresh parent bullet ready for your project name or wikilink. Repeat inside a group to build multi-level **Project → Sub-topic → AI record** outlines. With multiple blocks selected, right-click or click any status badge to bulk-update statuses in one step.
- **Fold/expand & right-click Pin**: older rounds stay folded by default so only the latest conclusion is shown; click `⋯ More N` / `› Collapse N` to toggle. Right-click any round (in Outline, Table, Cards, Timeline, or Reading View) and pick the top item **Pin as key record (stays visible when folded · Dreaming priority)**—pinned rounds stay visible with a subtle accent highlight even when folded and carry higher priority during Dreaming memory distillation. The same menu also copies conclusions, opens the original session, jumps to the parent task, re-delegates that round to another agent/model, or deletes the round.
- **In-place record views & fractal board**: switch any AI record in place between **Outline / Table / Cards / Timeline** (and export the active view) without touching the underlying Markdown. Any parent or sub-topic holding multiple task children gets a **Board N** toggle to open an in-place fractal Kanban board where dragging cards updates statuses.
- **Tidy journal layout (`⌃⌥L` / `Ctrl+Alt+L`) & lossless safeguards**: press `⌃⌥L` or click **Tidy journal layout** to group scattered top-level AI blocks under **Done / Doing / To do**, ordered by status priority and round count, while keeping your grouped parent trees and nested sub-blocks intact. Click any status keyword to manually lock it (a grouped menu separates task statuses including `todo4AI` from the `AI statuses` submenu), press `⌘⇧D` to mark `DONE` and move to Done, and edit any AI title or prose knowing Agent Deck will never overwrite hand-edited text; manual lines accidentally placed after `section:end` in Live Preview are auto-healed back into the section.
- **Clean Markdown (automatic internal-marker cleanup with 10-minute grace window)**: while a task is active, internal tracking block IDs (`^ad-*` and semantic task IDs) and HTML tracking comments (`<!-- ad-turn:... -->`, `<!-- ad-summary:... -->`, `<!-- ad-clock:... -->`, etc.) remain hidden in Editing and Reading views; when a task turns `DONE` (auto-archive, manual `DONE`, or shortcut), a **10-minute grace period** keeps identifiers intact in case you undo or unarchive briefly, and **the next sync/tidy after 10 minutes (or archiving into a done note) strips those internal markers automatically** while preserving `🔗` links, handwritten prose, code blocks, handwritten/`^mem-*`/mirror-referenced IDs, and `<!-- ad-pin -->`. Turning off **Group by project** and tidying removes `<!-- ad-journal-project -->`, and all internal markers are stripped before delegation or export (untouched past-day journals are never silently modified at midnight; `<!-- agent-deck:layout:start/end -->` comments are used only for tidyable layout frames).
- **Cross-day continuation references & live progress**: continuing an earlier day's session preserves the original start-day entry and merges active spans, while idempotently appending `- 📎 Continued [[<start-day>#^<blockId>|<Task title>]] · <span?> · <rounds?> · <Agent>` in today's AI section (in today's daily note, it displays a live read-only progress badge with current round, running/waiting state, current step, and tokens—clicking opens the session without altering historical journals or triggering duplicate writes; auto-ensures a permanent 6-char origin block anchor, hides HTML tracking comments, and supports manual-edit preservation, Nautilus Spiral compatibility, and automatic filtering in Dreaming/noise checks).
- **Journal sort order, Group by project & one-click folder add**: in both the daily journal header bar (Editing and Reading views) and the sidebar Overview, switch **Journal sort order** (**Default order (status and turns)** / **Time: newest first** / **Time: oldest first**) and toggle **Group by project** (inserts reversible `### <Project>` subheadings within each status section while preserving nested task trees). When today's local sessions ran in folders not yet added or registered, the journal header also offers **Project folders not yet added** (`+ <Project>`) buttons to add them straight to the sidebar **Projects** tab without editing note prose.
- **Unified conclusion layer & instant archive flip**: configure summary style, character limits, or a dedicated summarizer under Settings → Recording → **Task conclusions & summary model**; desktop/CLI archival flips open linked entries to `DONE` within 30s (preserving multi-session coexistence and manual locks) and cascades across parent-child subagent trees (Antigravity, Cursor, Claude).
- **Auto-log project `[[Wiki]]` prefix (`[[Project]] -> Task name`)**: enable **Wrap project prefix in [[Wiki]] link** (off by default) under **Settings → Recording → More settings → Record formatting rules** or via **More → Wrap auto-log projects in [[Wiki]]** in the journal bar so future auto-logged entries link straight to your project note as `[[Project]] -> Task name`. The same modal provides five one-click backfill scopes for existing journals (current note, latest 7, latest 30, all past journals, or custom-picked notes), cleanly handling optional legacy pre-`🤖` timestamps (plain or bold) while skipping project names with illegal wikilink characters (`[ ] | # ^ \ / : * ? " < >`) and notes marked `private: true` or excluded.
- **Sidebar 14-day chart legend sync**: removing or disabling an assistant from the sidebar **Agents** panel automatically removes it from the 14-day chart legend (omitting the legend row if none remain visible) while keeping all recorded stacked bar segments intact, alongside unified `12px` spacing around the top journal action bar.

### Pre-Estimating Tasks + Binding AI Sessions: Estimate vs. Actual Review with Nautilus Spiral

1. **How to write it (parent holds the estimate/plan, child `- ⏱` holds actual active time)**:
   - Write your estimated task or time-blocked entry in today's daily note, for example:
     - `- TODO [#A] Refactor auth module 1h` (explicit duration estimate `1h`)
     - `- TODO **10:30** Research caching 45m` (intermittent timestamp + estimate `45m`)
     - `- 14:00-15:00 Design review` (reserved time block)
   - Drag a sidebar session card or an existing AI auto-logged block onto that parent line (**nests as a child block by default**, or hold `⌥` to bind directly to the line).
2. **Default child `- ⏱` scheme & unified active-session timing**:
   - In **Settings → Recording → Journal & archive → Session timing scheme**, the default is **`Child ⏱ block (Default · Nautilus Spiral)`**: the parent headline, duration estimate, and timestamps stay untouched while live session spans are written to `- ⏱ HH:MM–HH:MM · total Xm · Xk tok · Agent`. If you prefer the legacy headline range (`HH:MM-HH:MM`), you can switch back to **`Leading HH:MM-HH:MM (Legacy)`** in the same control.
   - Agent Deck uses the exact same activity segmentation logic as **Nautilus Spiral**: **events within `≤ 5 minutes` belong to the same active span, overlapping multi-session segments are union-deduplicated, and manual `DONE` clicks or desktop archive timestamps are never treated as session end time**. With `<!-- ad-clock:... -->` signatures, Agent Deck and Nautilus Spiral Pomodoro `- ⏱` child lines coexist without overwriting one another.
3. **Reviewing Estimate vs. Actual in Nautilus Spiral**:
   - Nautilus Spiral merges multiple `- ⏱` lines under the same task and rolls up `- ⏱` time from nested `🤖` child blocks to the human parent task (or reserved event), so **Day review** and 30-day **Estimate vs. actual** accurately compare your upfront estimate against real net active duration.

## 4. Four Record Views & In-Place Fractal Boards

Inspect the exact same Markdown from multiple perspectives without rewriting the underlying file:

- **Four AI record views**: Outline, Table, Cards, and Timeline (interactive in Live Preview, clean read-only preview in Reading View), with view-aware export to PDF, HTML, Markdown, JSON, or CSV.
- **Pin & re-delegate**: Right-click any round in Outline, Table, Cards, Timeline, or Reading View to pin it as a key record (`<!-- ad-pin -->`, preserved when folded and prioritized by Dreaming) or re-delegate that round to your default agent or a chosen model.
- **In-place fractal boards**: Any block with multiple direct child tasks gets a **Board N** toggle (clean non-editable read-only preview in Reading View) — split by status or by group, drag cards across columns, zoom into nested sub-boards, inspect queued-stage pills, recover failed workers (`Retry failed`) or skip partial failures to start the next batch, re-dispatch `NEEDOK` cards (and from any card menu **re-dispatch with another agent in a new session** carrying `cwd` & handoff metadata, **Insert handoff record (auto-prefill)**, or **Copy handoff pack**), dismiss finished summary strips, use mirror cards (`![[Note#^block-id]]`) that write status changes back to the source note, and jump straight to the **Project task board**.

> **Cross-note project management & local project notes**: For the complete guide on organizing local folders in the sidebar **Projects** tab, binding project notes with reversible `AGENTS.local.md` symlink injection for Codex / DeepSeek Harness, tracking exclusive / `log-folder` review notes alongside daily journals, bidirectional mirroring, and the **5-column Project Task Board**, see [[Project Management\|Project-Management.en]].

## 5. Squads, Planning & Workbench

- **Goal → `task.md` → Board**: Run `Plan: turn this line into task.md` to break a single goal line into steps with acceptance criteria; the output automatically opens as a board.
- **Staged squads & Steward loop**: Five built-in squads (full-stack, debugging/refactoring, research & docs, deep report, long-form writing) that skip missing CLIs and disabled/rate-limited agents; switch planner models on demand, validate working directories before launch, stagger file-overlapping tasks into **Batch 1 / 2 / 3** with automatic upstream summary and `Answers/` archive path handoffs, inject direct-execution instructions when "Skip confirm-first" is checked (or hold in `NEEDOK` until answered via reply/desktop/re-dispatch when unchecked), and let the Steward agent synthesize results once complete (with a 15-minute mid-run stall check covering both workers and the Steward).
- **Workbench overview**: Run `Workbench: refresh overview` to generate a single index note listing active boards, memory statistics, and recent plans.

## 6. Concurrency Pacing & Quick Capture: `todo4AI` Staged Queue & Secondary Sessions

- **Quick Capture to Daily Journal**: when an idea hits mid-work without wanting to lose editor context, click **Quick capture / add staged task** at the top of the Agent Deck panel or run Agent Deck's first command `Quick capture to daily journal / add staged task (stay in current note)`:
  - Press `Enter` (`Shift+Enter` for newline) to append silently into today's handwritten section, preserving multi-line children and `@agent` mentions.
  - Press `⌘+Enter` (`Ctrl+Enter`) or click **Add to staged (todo4AI)** to save `- todo4AI <task>` straight into the staged queue (respects `journalPolicy.mode === "manual"` without creating an empty journal prematurely).
- **`todo4AI` staged queue & batch dispatch**: Agent Deck scans `- todo4AI ...` tasks (plus draft-linked items) across both **today's journal** and the **currently open note**, showing a compact **Staged (N)** bar at the top of **Now** (with `{n} free` slot indicator):
  - Click **Send next** or an item's **Send** button to dispatch one task immediately (leading `todo4AI` is stripped from the prompt sent to the agent).
  - Click **Batch send** to open the batch preview modal, review resolved project folders, toggle items, and **change each row's target agent** before dispatching concurrently.
- **WIP soft guardrail & slot-freed pull nudge**: configure **Focus slot limit** (default **3**, range `1–10` or off) under Settings → Delegation → Multitasking & terminals. When focus active sessions reach the cap, the confirm modal warns gently and offers **Stage (todo4AI)** instead of blocking. When active focus count later drops below the cap while staged items remain, a subtle 8s notice (5-minute cooldown) offers one-click pull/batch review.
- **Schedule journal tasks**. Enable the switch under Settings → Delegation → Multi-tasking & terminal. On the daily note for the planned date, write `- TODO 09:00 @codex Verify the data`, or use `- TODO A 09:00 @codex` with indented instructions. Keep Obsidian running during the scheduled minute. The requested agent runs in the background and Agent Deck writes the result below the original task. To run a task marked ⏰ as missed, send it manually.
- **Generate a work log (Daily / Weekly / Monthly)**: click **More → Work log** in the journal action bar, pick **Daily**, **Weekly**, or **Monthly**, and choose the summarizing agent:
  - **Scope, preview & format matching**: defaults to the currently open daily note's date (or today if none is open), supports backfilling a past date, ISO week (Mon–Sun), or month (rejecting future periods), and previews the exact output path beforehand. Files are saved under `Agent Deck/工作日志/` and named to match your configured daily note format (for example `YYYY_MM_DD` → `2026_12_06.md`, `2026_W49.md`, `2026_12.md`; also respects `-`, `.`, `年`, compact formats, and enabled Periodic Notes weekly/monthly formats).
  - **Coherent prose & lossless regeneration**: summarizes every recorded round per task into flowing multi-paragraph prose (stripping `^id` block anchors with zero `<!-- ad-worklog:... -->` comments). Built-in English and Chinese instructions tailor to each period and UI language, or can be replaced wholesale in **Settings → Recording → Work log**. Regenerating rewrites the summary body while preserving everything from the literal heading `## 手写补充` onward intact, and skips `private: true` or excluded notes.
- **Secondary concurrency dimming (Ambient)**: check **Dispatch as secondary concurrency (quiet alerts)** when launching, or right-click any card in the sidebar to **Move to secondary** / **Promote to focus**:
  - Secondary sessions live in a collapsible **Secondary** group at the bottom of the sidebar.
  - They still track and auto-journal normally, but silence non-permission alerts and yield priority to focus sessions in sidebar badges, Reply inbox ordering, `Ctrl+Alt+N` jumping, and the macOS menu bar.

## 7. Cross-Agent Task Relay & Portable Handoff Packs

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/MatsuriMW/images@main/agent-deck-guide/task-handoff-relay.webp" width="880" alt="Agent Deck cross-agent task handoff: right-click task menu for Insert handoff record and Copy handoff pack alongside an auto-prefilled 🔁 交接 subtree">
</p>

When a task moves from one AI client to another (for example Antigravity → Codex, or from Obsidian / CLI into a desktop app or web chat), Agent Deck separates "agent replied" from "local artifact exists and passed checks", anchoring working directories, versions, and remaining work right inside the original task block:

- **Structured handoff subtree under the task**: Place a `- 🔁 交接：` subtree beneath any task with child fields (both Chinese labels `📁 工作目录`, `📌 版本`, `📦 产物`, `✅ 已完成`, `🧪 验证`, `⏭️ 待办` and English labels `CWD`, `Version` / `Branch` / `Commit`, `Deliverables` / `Artifacts`, `Done`, `Checks` / `Verified`, `Next` / `Todo` are parsed):
  - `📁 工作目录` (`CWD`): Actual workspace directory (including linked git worktrees)
  - `📌 版本` (`Version`): Branch and short commit tag (such as `branch @sha (worktree)`)
  - `📦 产物` (`Deliverables`): Artifact paths & version hints, checked against disk and dirty git state before dispatch
  - `✅ 已完成` (`Done`): What the previous agent completed and verified
  - `🧪 验证` (`Checks`): Tests or verification commands run and their results
  - `⏭️ 待办` (`Next`): Concrete remaining work for the next agent
- **Three entry points**:
  - **Task right-click menu** (shown only on task list items, not plain headings): **Insert handoff record (auto-prefill)** and **Copy handoff pack (paste to any client)**.
  - **Fractal board card menu**: re-dispatch to another agent (new session), **Insert handoff record (auto-prefill)**, and **Copy handoff pack**.
  - **Command palette**: `Current task: insert handoff template (artifacts / checks / next)`, `Current task: copy handoff pack (paste to any client / web)`, and `Current task: import pending handoff proposals`.
- **Linked Git worktree continuity & live deliverable checks**: Auto-prefill detects the active git branch, short SHA, linked worktree status (`branch @sha (worktree)`), dirty/uncommitted deliverable files, and the latest round summary. Re-dispatching preserves the handoff `cwd` / worktree **without overwriting** the parent repository's mapping in `settings.projectFolders`, and attaches live deliverable existence & dirty-file checks to the prompt.
- **Universal relay for closed & web clients (e.g., Orca, browser chats)**: Copying a handoff pack strips internal plugin identifiers (`^ad-*` and agent semantic IDs) into clean standalone Markdown ready to paste into any client without ACP or MCP support.
- **External MCP / CLI handoff proposals (append-only)**: External agents can call `vault_read(include_handoff=true)` (or CLI `vault-read --include-handoff`) to read task handoff subtrees, `Agent Deck/Answers/`, and `Agent Deck/交接/`. With `--allow-write`, MCP `handoff_propose` or CLI `handoff-propose` writes append-only `status: proposed` notes under `Agent Deck/交接/` (inspectable via CLI `handoff-list`)—never modifying user notes until imported explicitly in Obsidian.
