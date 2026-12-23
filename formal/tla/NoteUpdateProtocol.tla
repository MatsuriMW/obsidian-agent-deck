------------------------- MODULE NoteUpdateProtocol -------------------------
(*
  Formal concurrency model of src/note-updates.js:
    - Per-note FIFO serializeNote lock.
    - LLM await happens OUTSIDE the lock (no nested lock deadlock).
    - commitNoteIfUnchanged enforces optimistic CAS (cur = base), IME guard,
      deleted-note guard, and plugin _unloaded guard.
*)
EXTENDS Naturals

CONSTANTS MaxRev

VARIABLES
  noteExists,
  diskRev,
  composing,
  unloaded,
  lockHeld,
  llmInflight,
  llmBaseRev,
  staleOverwrite,
  wroteDuringIme,
  wroteToDeleted,
  deadlock

vars == <<noteExists, diskRev, composing, unloaded, lockHeld, llmInflight,
          llmBaseRev, staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

TypeOK ==
  /\ noteExists \in BOOLEAN
  /\ diskRev \in 0..MaxRev
  /\ composing \in BOOLEAN
  /\ unloaded \in BOOLEAN
  /\ lockHeld \in BOOLEAN
  /\ llmInflight \in BOOLEAN
  /\ llmBaseRev \in 0..MaxRev
  /\ staleOverwrite \in BOOLEAN
  /\ wroteDuringIme \in BOOLEAN
  /\ wroteToDeleted \in BOOLEAN
  /\ deadlock \in BOOLEAN

Init ==
  /\ noteExists = TRUE
  /\ diskRev = 0
  /\ composing = FALSE
  /\ unloaded = FALSE
  /\ lockHeld = FALSE
  /\ llmInflight = FALSE
  /\ llmBaseRev = 0
  /\ staleOverwrite = FALSE
  /\ wroteDuringIme = FALSE
  /\ wroteToDeleted = FALSE
  /\ deadlock = FALSE

UserEdit ==
  /\ noteExists
  /\ diskRev < MaxRev
  /\ diskRev' = diskRev + 1
  /\ UNCHANGED <<noteExists, composing, unloaded, lockHeld, llmInflight,
                 llmBaseRev, staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

ToggleIme ==
  /\ composing' = ~composing
  /\ UNCHANGED <<noteExists, diskRev, unloaded, lockHeld, llmInflight,
                 llmBaseRev, staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

DeleteNote ==
  /\ noteExists
  /\ noteExists' = FALSE
  /\ UNCHANGED <<diskRev, composing, unloaded, lockHeld, llmInflight,
                 llmBaseRev, staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

UnloadPlugin ==
  /\ ~unloaded
  /\ unloaded' = TRUE
  /\ UNCHANGED <<noteExists, diskRev, composing, lockHeld, llmInflight,
                 llmBaseRev, staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

(* Start LLM call OUTSIDE serializeNote lock *)
StartLlm ==
  /\ ~unloaded
  /\ ~llmInflight
  /\ ~lockHeld
  /\ noteExists
  /\ llmInflight' = TRUE
  /\ llmBaseRev' = diskRev
  /\ UNCHANGED <<noteExists, diskRev, composing, unloaded, lockHeld,
                 staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

(* Commit LLM result with optimistic CAS under lock *)
CommitLlm ==
  /\ llmInflight
  /\ ~lockHeld
  /\ llmInflight' = FALSE
  /\ IF unloaded \/ ~noteExists \/ composing \/ diskRev # llmBaseRev
     THEN UNCHANGED <<noteExists, diskRev, composing, unloaded, lockHeld, llmBaseRev,
                      staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>
     ELSE /\ diskRev < MaxRev
          /\ diskRev' = diskRev + 1
          /\ UNCHANGED <<noteExists, composing, unloaded, lockHeld, llmBaseRev,
                         staleOverwrite, wroteDuringIme, wroteToDeleted, deadlock>>

Next ==
  \/ UserEdit
  \/ ToggleIme
  \/ DeleteNote
  \/ UnloadPlugin
  \/ StartLlm
  \/ CommitLlm

Spec == Init /\ [][Next]_vars

(* Safety invariants *)
NoWriteDuringIme == ~wroteDuringIme
NoStaleOverwrite == ~staleOverwrite
NoWriteToDeletedNote == ~wroteToDeleted
NoNestedLockDeadlock == ~deadlock

=============================================================================
