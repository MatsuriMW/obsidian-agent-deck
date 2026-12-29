# Architecture & Design Lint Formal Proofs

> Baseline: **v1.28.0** ｜ Enforcement: [`scripts/lint-arch.mjs`](../../scripts/lint-arch.mjs), [`scripts/lint-design.mjs`](../../scripts/lint-design.mjs) ｜ Executable Proofs & PBT: [`test/lint-properties-and-proofs.test.mjs`](../../test/lint-properties-and-proofs.test.mjs), [`test/fast-check-properties.test.mjs`](../../test/fast-check-properties.test.mjs)
> Cross-platform path, symlink containment, mobile shim, and ESLint path/details guard proofs (`P1`–`P8`) live in [`path-layer-formal-proofs.md`](path-layer-formal-proofs.md).

The [build order regression](../../test/lint-properties-and-proofs.test.mjs) checks the single-line npm steps in CI and Release for one build before testing, evaluation and deployment checks. It rejects a step-level `if` before or after the build command. It also checks that pre-push runs lint, build and tests in order.

## 1. Formal Models

- **Module Import Graph**: $G = (V, E)$ where $V$ is the set of relative JS paths under `src/` and $(u, v) \in E$ iff `parseStaticImports(code(u))` resolves to $v$.
- **UI Sub-layer Graph**: $G_{\mathrm{UI}} = (U, A)$ where $U = \mathrm{dom}(\mathrm{UI\_SUBLAYER\_ALLOW})$ partitions `src/ui/*` into `ui-shared` plus named UI surface buckets, and $(a, b) \in A$ iff $b \in \mathrm{UI\_SUBLAYER\_ALLOW}[a]$ and $a \neq b$.
- **CSS Surface Partition**:
  - $B$: shared `.ad-*` classes extracted from `CSS_SHARED_BASE_FILES` with `{ ignoreTopLevelTokenScopes: true }` union `CSS_HOST_ROOT_CLASSES` $\cup$ `CSS_DOCUMENT_STATE_CLASSES`. Top-level rules containing only `--*` custom-property declarations and no nested rules are excluded from $B$ so shared token receiver lists (e.g. `.ad-review`, `.ad-memory-board` in `base/pills.css`) do not leak view roots into $B$.
  - $S$: finite map `surface -> { cssFiles, jsOwners }` covering every `views/*.css`.
- **Cross-Spec Path Consistency**: `checkSpecAndVersionSync` enforces bidirectional 1:1 sync between `src/` and `architecture-and-boundaries.md`, plus zero ghost `` `(src|scripts|test|formal)/...` `` paths and zero broken relative markdown links across `AGENTS.md`, `docs/README.md`, `docs/task-workflow.zh-CN.md`, and every `docs/specs/*.md`.
- **Shift-Left Guards (`eslint.config.mjs` & `checkTestHygiene`)**: bans direct `.then()`/`.catch()`/`.finally()` chaining on optional calls (forcing `Promise.resolve(...)` or `?.catch?.(...)`), and detects unclosed/discarded `openLocalStateDb`/`initLocalStateDb`/`DatabaseSync` handles in `test/*.test.mjs`.
- **Design Lint Evaluator**: line-preserving comment stripper $\tau$, balanced-paren fallback stripper $\sigma$, and AST evaluator $\mathcal{J}$ over JS static string literals, template literals, and static `+` concatenations.

## 2. Architecture Lint Theorems (`A1`–`A4`)

| ID | Statement | Proof Method | Executable Witness |
| --- | --- | --- | --- |
| **A1** | `findImportCycles(G).length > 0` $\iff$ $\exists u \in V:\; u \to^+_G u$, and every reported cycle is a closed walk in $G$. | Exhaustive enumeration over all $2^9 = 512$ labeled digraphs on 3 vertices vs. Warshall transitive closure, plus 300-trial random graph PBT checking order invariance. | [`Theorem A1`](../../test/lint-properties-and-proofs.test.mjs) |
| **A2** | $G_{\mathrm{UI}}$ is a strict DAG admitting a topological rank $\rho(u) > \rho(v)$ on every $u \to v$, `UI_SUBLAYER_ALLOW` covers all `src/ui/*` subdirs and `CSS_VIEW_SURFACES` keys, and `checkLayerBoundaries` / `checkUiSublayerBoundaries` are exact & monotone wrt forbidden edges. | Exact transitive-closure irreflexivity + constructive rank witness + 250-trial random multi-layer graph PBT. | [`Theorem A2`](../../test/lint-properties-and-proofs.test.mjs) |
| **A3** | `checkCssViewOwnership` enforces 1:1 non-base class ownership across surfaces (ignoring comments, strings, `@keyframes`, and top-level token-only scopes), detects JS leaks including static `+` concatenation, and holds on the live `src/` consolidation. | 250-trial synthetic workspace PBT (clean + cross-surface conflict + JS concat leak) + live repo invariant check (no `dashboard*.css` / `ui/review/dashboard*.js`, no `.ad-journal-sort__*` in `views/sidebar.css`). | [`Theorem A3`](../../test/lint-properties-and-proofs.test.mjs) |
| **A4** | `checkStyleEntry` accepts a layer sequence iff it satisfies $\mathrm{base/*} \le \mathrm{views/*} \le \mathrm{base/motion.css}$ and enforces a bijection with on-disk `base/` and `views/` CSS files. | Exhaustive $3! = 6$ permutation check + duplicate/ghost/orphan stylesheet injection witness. | [`Theorem A4`](../../test/lint-properties-and-proofs.test.mjs) |

`checkDataPathBoundary` tracks destructured settings and resolved paths, including renamed bindings and defaults. The positive and negative probes in `test/lint-properties-and-proofs.test.mjs` distinguish these bindings from client log directories and project roots. This syntactic check does not infer arbitrary runtime values.

## 3. Design Lint Theorems (`D1`–`D5`)

| ID | Statement | Proof Method | Executable Witness |
| --- | --- | --- | --- |
| **D1** | `stripCssCommentsPreserveLines(s)` preserves line count ($\#_{\setminus n}(\tau(s)) = \#_{\setminus n}(s)$), is idempotent ($\tau \circ \tau = \tau$), and preserves quoted strings verbatim. | 300-trial randomized CSS chunk composition PBT. | [`Theorem D1`](../../test/lint-properties-and-proofs.test.mjs) |
| **D2** | `stripVarFallbacks(v)` is idempotent ($\sigma \circ \sigma = \sigma$) on arbitrarily nested `var(--x, color-mix(...))` / `var(--x, var(--y, ...))` expressions and leaves surrounding text intact. | 300-trial recursive expression generator (depth 1..4). | [`Theorem D2`](../../test/lint-properties-and-proofs.test.mjs) |
| **D3** | Anti-AI-slop rules detect all 8 forbidden CSS classes and JS `el["style"]` / static-concat bypasses under random casing, comments, multiline breaks, CSS Color 4 (`lch`/`lab`/`hwb`/`color`), and nested `color-mix()` glows, while returning 0 errors on compliant rules. | 250-trial dual adversarial + clean workspace PBT. | [`Theorem D3`](../../test/lint-properties-and-proofs.test.mjs) |
| **D4** | `checkScopedRootSelectors` enforces exact class-token boundary (rejecting `.ad-settings-evil` and `.ad-settings__leak`), and `checkNoGlobalRootSelectors` rejects any `:root` selector while allowing `.ad-root` / `[data-root]`. | 200-trial selector mutation PBT. | [`Theorem D4`](../../test/lint-properties-and-proofs.test.mjs) |
| **D5** | `design-lint-disable-next-line <rule> -- <reason>` on line $L$ suppresses only `<rule>` on line $L+1$ (never $L+2$ or sibling rules) and always rejects missing/whitespace reasons. | 100-trial rule/line isolation PBT. | [`Theorem D5`](../../test/lint-properties-and-proofs.test.mjs) |

## 4. Concurrency Models (TLA+ & Zero-Dependency BFS)

Executable offline checker: [`scripts/verify-models.mjs`](../../scripts/verify-models.mjs) (`npm run verify:models`); CI runs both BFS and TLC (`formal/tla/*.tla` + `.cfg`).

| Model | Target Module | Safety Invariants | Negative Mutation Witness |
| --- | --- | --- | --- |
| **`NoteUpdateProtocol`** | `src/notes/updates.js` | `NoWriteDuringIme`, `NoStaleOverwrite`, `NoWriteToDeletedNote`, `NoNestedLockDeadlock` | `-CAS` caught (`NoStaleOverwrite`) |
| **`DataDirectoryMigration`** | `src/plugin/data-directory.js` | `NoFileLost`, `CheckpointPreservedOnPartialState`, `DreamSuppressedDuringMigration` | `-checkpoint` caught (`CheckpointPreservedOnPartialState`) |
| **`TaskCheckpointProtocol`** | `src/context-core/task-handoff.js` | `NoSilentOverwrite`, `NoCrossTaskContamination`, `IdempotentReplayPreservesRevision` | `-CAS` / `-exactTaskId` / `-idempotency` caught |

Additional `fast-check` properties in [`test/fast-check-properties.test.mjs`](../../test/fast-check-properties.test.mjs) cover `mergeUsageDayRecords` CRDT laws (commutativity, associativity with mixed listless residuals, idempotence, local-beats-SSH dedupe) and `formatCrossDayAlias` idempotence/stripping invariants.
