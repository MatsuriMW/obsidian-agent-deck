[中文](Long-Term-Memory-Dreaming) ｜ **English**

# Long-Term Memory (Dreaming)

Agent Deck closes the loop between daily execution and durable personal/project knowledge:

```text
Daily work / delegation → Auto-journal → Dreaming distils candidates → Human review → Auto-injected on next dispatch
```

## 1. Two Storage Modes

Under Settings → Dreaming, choose between two mutually exclusive modes (explicit migration supported):

- **One note per memory (Recommended)**: Each memory is a standalone Markdown file under `Agent Deck/记忆/*.md` with frontmatter (`id / title / kind / type / state / date / project / domain / sources`). Dispatch and internal queries parse YAML locally and pass only needed prose/fields—never dumping raw YAML frontmatter into prompts.
  - Browse and filter via the **Base table** (`Agent Deck/记忆.base`), which exposes by-project and by-domain views for new stores while losslessly preserving any custom columns, filters, or sorts in existing Base files.
  - Drag across states in the **Memory board**, including a dedicated pending-proposals queue and batch/individual approval controls.
  - Review one by one (confirm / reject, toggle `always_inject` pinned profile, assign project or mark shared, or jump straight to the local 1-hop graph).
- **Single-file mode**: Writes into `Agent Deck/长期记忆.md`, preserving your handwritten preamble and manual sections while updating only the `<!-- ad:memory:start -->` generated block.

## 2. Traceability, Project Glossary, Memory Graph & Precision Recall

- **Bidirectional backlinks & micro-badges**: Every memory links back to its source journal block (`^mem-*`) so agents can verify original context; the source journal line also receives a backlink. The editor collapses trailing `^mem-*` block anchors into subtle micro-badges to keep prose clean while preserving anchor navigation.
- **Per-project Glossary & quick correction**: Maintain canonical definitions and aliases in `Projects/<project>/术语表.md` (or a note linked via `glossary: "[[path]]"` on the project page). The same acronym can carry different meanings across projects without cross-project leakage, and unknown projects never guess. Use **Correct project glossary** in the Project Workbench to submit a correction; the active definition stays unchanged until confirmed in single-entry review against the original quote, rolling back keeps superseded rules retired, and full approval history is queryable via CLI `glossary --history` or MCP `memory_glossary`.
- **Learning signals & scope review**: In one-note-per-memory mode, writing `✍️ 答：术语更正：term = new definition`, `✍️ 答：验收通过：result`, or `✍️ 答：已实测：result` under a task generates reviewable Markdown proposals. New proposals inherit project/domain from source tasks/notes when unambiguous; uncertain scopes stay `scope_pending: true` until assigned or explicitly marked shared during review.
- **Proposed-memory isolation (`status: proposed`) & version-bound approval**: Dreaming proposals, replacements, merges, and external `memory_propose` (`--allow-write`) entries land as `status: proposed` (logged in `<dir>/log.md`) and stay excluded from default `memory_*` searches, default graph views, and dispatch prompts until approved; human-confirmed rules cannot be silently deactivated by unreviewed model edits.
- **Pin boosting**: Pinning a round (`<!-- ad-pin -->`) prioritizes it during Dreaming extraction and boosts its weight.
- **Memory health check & consolidation**: Run `Memory: health check` to list entries missing sources, pending confirmation, >90-day zero-hit AI candidates, or potential duplicates; periodic consolidation deduplicates entries and archives expired notes into `archive/`.
- **Memory import**: Import external `.md / .json / .zip` archives via zero-token splitting or LLM distillation.
- **Memory Graph**: Opening from the Project Workbench focuses on active, human-verified memories in the current project; opening from a single note opens its **1-hop neighborhood**. Edges clearly distinguish **extends**, **supersedes**, **conflicts_with**, and **source block** links, with on-demand toggles for pending, historical, or source nodes and direct entry into single-item review.
- **Precision recall & noise pruning**: Automatic recall enforces project boundaries, strips active project-name echoes when task keywords are present, avoids implicit project-homepage graph seeds, removes the single-bigram waiver for same-project noise, supports colloquial symptom triggers via `description` / `tags` / `concepts`, prunes weak low-relevance tails (allowing `< 5` or empty results), filters common English filler words, expands regular singular/plural aliases, and applies mild same-source discounting.

## 3. External Agent Access (MCP / CLI)

Under Settings → Experiments → **External Agent Access (MCP / CLI)**, detect and configure **9 external clients** in one click (Claude Code, Codex, Cursor, Antigravity, Claude Desktop, Gemini CLI, OpenCode, DeepSeek Harness Desktop/ACP):

- Backed by the zero-dependency `memory-query` CLI and stdio `memory-mcp` server exposing **11 read-only tools** (7 `memory_*` tools including `memory_profile` & `memory_glossary`, all accepting `--scope all|shared` / `scope=shared` to restrict queries to the published shared layer, plus 4 `vault_*` tools powered by built-in SQLite FTS5 with `cjk_bigrams` CJK indexing and column-weighted BM25 ranking) alongside `memory://index` and `memory://profile` resources; toggle full tools vs. `memory_*`-only, and optionally enable `--allow-write` to permit append-only `memory_propose` and `handoff_propose` proposals.
- Supports explicit `--domain` / `domain` filtering, anchor-first `with_source` verification (with line-range + quote fallback and drift warnings), `vault_read(include_handoff=true)` / CLI `--include-handoff` for explicit handoff context (`Agent Deck/Answers/` and `Agent Deck/交接/`), and the zero-LLM DeepSeek Harness Direct Recall Hook (`dsh-desktop` / `dsh-acp` `agent/pre-step`) with session-level deduplication.
- Vault search strictly validates paths against symlink escape, excludes AI auto-log subtrees (`excludeAiLogs`) and `Agent Deck/` generated folders by default, complementing Dreaming's default `ai-records` distillation scope (`all` optional).

## 4. Privacy & Security Guardrails

- **Local first**: Scheduled daily Dreaming (`dream.enabled`) is off by default and only sends the last 14 days of AI auto-logged records (or full journals when switched to `all`) to your configured local CLI or OpenAI-compatible model when explicitly run, prompting before any billed API call.
- **`private` isolation**: Notes marked `private: true` are filtered before concept catalog, alias, relation, or evidence indexing—never entering Dream model inputs, delegations, graphs, or MCP/CLI responses.
- **Offline security replay**: Replay the last 7 or 30 days of historical tool calls from the Dashboard across all 22 built-in clients (including Antigravity path normalization, DeepSeek Harness `tool-call`, WorkBuddy desktop `function_call`, Kimi Wire, Gemini CLI `.json` and v0.70+ `$patch` JSONL, ChatCut and isolated ACP transcripts, and Hermes active/compacted SQLite rows) plus custom tracking sources (`customTrackingFormat` routing), explicitly noting cloud/encrypted clients without local tool logs; outputs a redacted High / Medium / Low Markdown report (`Agent Deck/安全审计.md`) whose frontmatter allowlist syncs directly to live ACP permission guardrails.

## 5. Selective Shared Memory Publishing & Portable Export

When you want to share selected project norms and verified memories with other agents or external Markdown tools while keeping personal notes private in your vault:

- **Strict private-by-default (`scope: private`)**: Existing memory files stay private without migration, and entries marked `private: true` cannot be shared. Toggle **Allow publishing to shared memory layer (`scope: shared`)** inside **single-entry review** (**Memory board** cards display a `Shared` badge), or use Command Palette entries for single-item or batch project updates:
  - `Memory: mark current entry shareable (scope: shared)`
  - `Memory: revoke current entry sharing (revert to private)`
  - `Memory: batch share or revoke by project…` (automatically skips `private: true`, proposed, and unverified entries)
- **Quiet settings placement & one-click / auto republish**: Publish, batch-by-project, export, and read-only shared MCP buttons sit inside the collapsible **Settings → Dreaming → Share memory with other agents → More settings** section:
  - **Preview, idempotent publish & diff-based revoke**: Click **Preview & publish shared memories** (or run `Memory: preview shared memory publish`, or CLI `share-preview` / `share-publish`). Agent Deck idempotently copies active, verified, non-private `scope: shared` memories as real Markdown files under `Agent Deck/共享记忆/` (never symlinks, avoiding iCloud/Git breakage) and tracks content hashes in `_published.md` so revoking an item and republishing deletes its published copy by ID diff.
  - **One-click / auto republish**: Enable **Auto-republish after changing sharing scope** (off by default) to sync immediately after toggling; when off, changing `scope` shows **Publish now** and **Preview** buttons directly in the notification toast.
- **Optional CLI filters & extra norm notes**: CLI `share-preview` / `share-publish` also accepts `--audience` (publish-time filtering only, **not an access control**) and `--note <rel.md>` to export selected vault norm notes alongside shared memories.
- **Automatic 3-tier link rewriting & privacy redaction**: Every publish or portable export rewrites links in priority order:
  1. Links/sources pointing to `private: true` notes or excluded directories → **redacted to a safe placeholder** (enforced even with `--no-portable`; privacy isolation strictly overrides provenance).
  2. Links to targets inside the published/exported set (including extra norm notes, when portable mode is on—the default) → relative portable Markdown links `[display](./path.md#heading)`.
  3. Non-private targets outside the shared set (when portable mode is on) → readable plain text so external editors never receive dead `[[wikilinks]]`.
- **External folder export & read-only shared MCP**: Click **Export portable directory…** inside **More settings** (or CLI `share-publish --out <dir> [--note <rel.md>] [--no-portable]`) to export a clean directory any Markdown tool can open, or click **Copy read-only shared MCP config** to copy an external MCP config pinned to `--scope shared`.
