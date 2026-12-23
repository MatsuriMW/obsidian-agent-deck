[中文](Home) ｜ **English**

# Agent Deck Wiki

> **A multi-client AI control deck with Markdown, outlines and journals as the single source of truth — plus a closed-loop long-term memory system.**

Welcome to the **Agent Deck** user documentation. Whether you are bringing your local AI agent sessions into Obsidian for the first time or building a full loop from daily journal delegation to Dreaming long-term memory, you can jump straight to the guide you need below.

## Vision

The goal of redesigning the harness is to continuously gather users’ conversations and work records from different agent clients and turn them into reusable context to support [time management](https://github.com/MatsuriMW/nautilus-spiral), [build long-term memory](https://github.com/MatsuriMW/obsidian-agent-deck), and [help people learn from their work](https://github.com/MatsuriMW/card-walk). The resulting context layer keeps supporting future work.

| Used by | How it works |
| --- | --- |
| **AI agents** | Agent Deck tracks local conversations across agents and receives messages from ACP sessions. Dreaming distills memories from work records, and the LLM Wiki organizes the knowledge. Relevant context carries into the next task, and new results go back into the records for future work. |
| **People** | Spaced repetition (SRS, in development) helps you revisit knowledge and lessons from work until you can use them yourself. Think of it as fine-tuning your own weights. |
| **Nautilus Spiral** | This context becomes an activity log. See what you did and how long it took, then compare your planned and actual time to manage your time and review your work. |

### Design references

- Agent Deck uses local Markdown as the source of truth for tasks, project knowledge, and collaboration records. You can read and edit those files in a plain text editor and choose which context to share with the next tool. References: [file over app](https://stephango.com/file-over-app) · [Interoperable Context](https://interoperable-context.org/letter)
- OKF informs how Agent Deck records memory sources, verification, and expiry. Dreaming draws on Supermemory's approach to extracting and updating memories. Each memory is stored as a Markdown note you can review. [Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) · [Supermemory](https://supermemory.ai/blog/how-ai-memory-works/)
- Turn what you learn at work into flashcards and use spaced repetition (SRS, in development) to schedule reviews until you can apply what you learned. Think of it as fine-tuning your own brain by writing knowledge into its weights. [FSRS](https://github.com/open-spaced-repetition/fsrs4anki/wiki/ABC-of-FSRS) · [Anki](https://apps.ankiweb.net/) · [RemNote Universal Descriptors](https://help.remnote.com/zh-CN/articles/6030778-%E9%80%9A%E7%94%A8%E6%8F%8F%E8%BF%B0%E7%AC%A6)

## Core Positioning

- **Markdown, outlines & journals as the single source of truth**: Every tracked session record, task status, dispatch draft/snapshot, skill card, and long-term memory lives as plain Markdown in your Obsidian vault — no opaque proprietary database. Hand-edited titles and prose are never overwritten.
- **Multi-client control deck**: Unifies **22 built-in local agents + SSH Remote Servers (8 CLIs, read-only) + any Custom ACP CLI + Custom Tracking Sources**, covering mainstream model families (**Claude, GPT / Codex, Gemini, DeepSeek, Qwen, MiniMax, Kimi, Doubao, Grok**, plus local Ollama) with dedicated local tracking for Chinese agent clients & creative suites (**DeepSeek Harness, MiniMax Code, QwenWork, Qoder, WorkBuddy, Kimi Code, Doubao Work, TeleAgent, Trae, ChatCut**), multi-agent aggregators (**T3 Code / Cindy / Orca** with automatic underlying-session deduplication), and 1-click discovery for internal/forked & **Pi / OpenClaw-style** clients.
- **Closed-loop long-term memory**: Daily work is automatically logged to your journal, distilled by **Dreaming** into editable, source-linked memories, and automatically injected by relevance into future delegations.

## Core Architecture & Information Flow

```mermaid
flowchart LR
  subgraph NOTE["Your Notes (Markdown)"]
    direction TB
    Task["Tasks & Planning\nJournals · todo4AI & Scheduled · Project Notes · 5-Col Board · Q&A"]
    Views["Views & Logs\n4 Views (Table Default) · Cross-Day Ref · Work Logs (D/W/M)"]
  end
  subgraph PREP["Context & Handoff"]
    direction TB
    Ctx["Context Gathering\nOutline · Wikilinks · Project Rules & Symlink · Skills · Privacy Filter"]
    Relay["Drafts & Task Relay\nPre-Send Preview · Switch Agent · Portable Handoff Pack"]
  end
  subgraph AGENTS["Your AI Tools"]
    direction TB
    Run["22 Built-in + Remote & Custom\nLocal CLI & Desktop · Remote Servers · Custom Sources"]
    Logs["Activity Records (Read-Only)\nIncremental Tracking · Archive Sync · Touch Nothing"]
  end
  subgraph DECK["Control & Write-Back"]
    direction TB
    Panel["Unified Overview\nSidebar (Overview / Projects) · Task Board · Reply Inbox · Menu Bar"]
    Sync["Note Write-Back\nDaily Sort & Group · Active Time & Summary · Keep Edits"]
  end
  subgraph MEMORY["Review & Memory"]
    direction TB
    Insight["Review & Dreaming\nInsights · Memory Graph · Glossary · Approval"]
    Share["Shared Memory & Lookup\nPrivate by Default · Selective Share · On-Demand"]
  end
  Task -->|"Delegate"| Ctx
  Ctx -->|"Prepare"| Relay
  Relay -->|"Start / Continue"| Run
  Run -->|"Conversations"| Logs
  Logs -->|"Auto Track"| Panel
  Panel <-->|"Drag Bind / Jump"| Task
  Logs -->|"Summarize"| Sync
  Sync -->|"Write Back"| Views
  Logs -->|"Usage & History"| Insight
  Views -->|"Note Evidence"| Insight
  Insight -.->|"Confirmed Memory"| Ctx
  Insight <-->|"Review & Publish"| Share
  Share -.->|"Read On Demand"| Run
```

## Documentation Map

| Page | Best for |
| --- | --- |
| [[Quick Start\|Quick-Start.en]] | Installing Agent Deck and running your first tracking → journaling → delegation loop in 3 minutes |
| [[Beginner's 5-Minute Guide\|Beginner-Guide.en]] | Plain guide for light users: folder roles, 1-step archiving, Claude + DeepSeek duo, and clean layout |
| [[Supported Agents & Models\|Supported-Agents-and-Models.en]] | Full 22-agent matrix (including Chinese clients, ChatCut & upfront setup prerequisites), **SSH remote 8-CLI tracking**, mainstream models, limits, Custom ACP & Custom Tracking Sources (including Pi / OpenClaw-style clients) |
| [[Core Workflow: Markdown as Harness\|Workflow-Markdown-Harness.en]] | Managing AI auto-logged records (drag-nest / group rows / Pin / tidy layout / `[[Project]]` wikilinks), daily/weekly/monthly work logs, notes as context, `todo4AI` staged queue & WIP guardrails, secondary concurrency dimming, Quick Capture, cross-day continuation refs, 4 record views, in-place fractal boards, **cross-agent task relay & portable handoff packs (with linked git worktrees & deliverable verification)** & skill card preview |
| [[Project Management\|Project-Management.en]] | Sidebar **Projects** view for local folders (including one-click additions from daily notes), project note binding & reversible `AGENTS.local.md` symlink context for Codex / DeepSeek Harness, tracking daily journals and Vault review logs together in the **5-column Project Task Board**, bidirectional mirroring, journal project grouping & Codex moved-project sync |
| [[Long-Term Memory (Dreaming)\|Long-Term-Memory-Dreaming.en]] | One-note-per-memory library, Base table (project/domain views) & memory board, per-project Glossary & quick correction, Memory Graph (project-focused / 1-hop / relation edges), `status: proposed` review isolation, **selective shared memory publishing & portable export (`scope: shared` / `--scope shared`)**, precision recall, SQLite FTS5 search, 9-client MCP / CLI & privacy boundaries |
| [[FAQ & Troubleshooting\|FAQ-and-Troubleshooting.en]] | macOS PATH, Trae & Cursor Hooks prerequisites, Windows status, `env:`/`secret:` keys & redacted diagnostics |

## Useful Links

- [Repository & English README](https://github.com/MatsuriMW/obsidian-agent-deck/blob/main/README.md) ｜ [中文 README](https://github.com/MatsuriMW/obsidian-agent-deck/blob/main/README.zh-CN.md)
- [GitHub Releases](https://github.com/MatsuriMW/obsidian-agent-deck/releases)
- [Roadmap & Wishlist](https://matsuri.site/portfolio/journal-workflow/#wishlist)
- **Community**: [Discord](https://discord.gg/hVPpAnChv7) ｜ [Douyin Group (抖音)](https://v.douyin.com/group/730667959339) ｜ [Xiaohongshu Group (小红书)](https://matsuri.site/portfolio/journal-workflow/#community) (hover QR also available in Settings → About → Community)
- [GitHub Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) ｜ [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues)
