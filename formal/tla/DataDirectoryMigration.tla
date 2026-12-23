----------------------- MODULE DataDirectoryMigration -----------------------
(*
  Formal crash-recovery model of src/data-directory.js.
  Models:
    - Persist settings.dataMigration checkpoint BEFORE moving any file.
    - Move files 1..N from old dir to new dir (skipping conflicts).
    - Failure / crash at any step -> rollback moved files (or keep checkpoint on partial rollback).
    - Resume after restart reconciles remaining files from checkpoint.
    - dreaming.busy & _suppressWatch remain TRUE throughout active migration.
*)
EXTENDS Naturals, FiniteSets

CONSTANTS Files  \* e.g. {"f1", "f2"}

VARIABLES
  phase,            \* "idle" | "checkpointed" | "moving" | "partial_failed" | "done"
  loc,              \* [Files -> {"old", "new"}]
  checkpointSaved,  \* BOOLEAN
  dreamSuppressed   \* BOOLEAN

vars == <<phase, loc, checkpointSaved, dreamSuppressed>>

TypeOK ==
  /\ phase \in {"idle", "checkpointed", "moving", "partial_failed", "done"}
  /\ loc \in [Files -> {"old", "new"}]
  /\ checkpointSaved \in BOOLEAN
  /\ dreamSuppressed \in BOOLEAN

Init ==
  /\ phase = "idle"
  /\ loc = [f \in Files |-> "old"]
  /\ checkpointSaved = FALSE
  /\ dreamSuppressed = FALSE

SaveCheckpoint ==
  /\ phase = "idle"
  /\ phase' = "checkpointed"
  /\ checkpointSaved' = TRUE
  /\ dreamSuppressed' = TRUE
  /\ UNCHANGED loc

MoveFile(f) ==
  /\ phase \in {"checkpointed", "moving"}
  /\ loc[f] = "old"
  /\ phase' = "moving"
  /\ loc' = [loc EXCEPT ![f] = "new"]
  /\ UNCHANGED <<checkpointSaved, dreamSuppressed>>

FinishMigration ==
  /\ phase \in {"checkpointed", "moving"}
  /\ \A f \in Files : loc[f] = "new"
  /\ phase' = "done"
  /\ checkpointSaved' = FALSE
  /\ dreamSuppressed' = FALSE
  /\ UNCHANGED loc

CrashAndRollbackFull ==
  /\ phase = "moving"
  /\ phase' = "idle"
  /\ loc' = [f \in Files |-> "old"]
  /\ checkpointSaved' = FALSE
  /\ dreamSuppressed' = FALSE

CrashAndRollbackPartial ==
  /\ phase = "moving"
  /\ \E f \in Files : loc[f] = "new"
  /\ phase' = "partial_failed"
  /\ dreamSuppressed' = FALSE
  /\ UNCHANGED <<loc, checkpointSaved>>

ResumeMigration ==
  /\ phase = "partial_failed"
  /\ checkpointSaved
  /\ phase' = "moving"
  /\ dreamSuppressed' = TRUE
  /\ UNCHANGED <<loc, checkpointSaved>>

Next ==
  \/ SaveCheckpoint
  \/ \E f \in Files : MoveFile(f)
  \/ FinishMigration
  \/ CrashAndRollbackFull
  \/ CrashAndRollbackPartial
  \/ ResumeMigration

Spec == Init /\ [][Next]_vars

(* Safety invariants *)
NoFileLost == \A f \in Files : loc[f] \in {"old", "new"}
CheckpointPreservedOnPartialState ==
  ((\E f \in Files : loc[f] = "new") /\ (\E g \in Files : loc[g] = "old")) => checkpointSaved
DreamSuppressedDuringMigration ==
  (phase \in {"checkpointed", "moving"}) => dreamSuppressed

=============================================================================
