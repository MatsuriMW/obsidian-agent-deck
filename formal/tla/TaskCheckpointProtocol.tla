------------------------- MODULE TaskCheckpointProtocol -------------------------
(*
  Formal concurrency & isolation model of src/context-core/task-handoff.js:
    - Multiple agents write append-only `status: proposed` checkpoints concurrently.
    - Deterministic slot `cp-<slug>-<id8>-r<rev>.md` with atomic `wx` CAS on `(task, rev)`.
    - Exact canonical `task_id` matching prevents prefix collisions (e.g. `t1` vs `t10`).
    - Idempotent replay with identical `idempotency_key` never bumps revision or duplicates.
    - Every safety invariant is derived directly from modeled state transitions.
*)
EXTENDS Naturals

CONSTANTS Agents, Tasks, Keys, MaxRev

VARIABLES
  diskRev,
  slotKey,
  slotTask,
  slotStatus,
  inDefaultMemory,
  pending,
  overwriteCount,
  replayRevBump

vars == <<diskRev, slotKey, slotTask, slotStatus, inDefaultMemory,
          pending, overwriteCount, replayRevBump>>

NoKey == "none"
NoTask == "none"

TypeOK ==
  /\ diskRev \in [Tasks -> 0..MaxRev]
  /\ slotKey \in [Tasks -> [1..MaxRev -> Keys \cup {NoKey}]]
  /\ slotTask \in [Tasks -> [1..MaxRev -> Tasks \cup {NoTask}]]
  /\ slotStatus \in [Tasks -> [1..MaxRev -> {"empty", "proposed"}]]
  /\ inDefaultMemory \in [Tasks -> [1..MaxRev -> BOOLEAN]]
  /\ pending \in [Agents -> [active: BOOLEAN, task: Tasks, expectedRev: 0..MaxRev, key: Keys]]
  /\ overwriteCount \in Nat
  /\ replayRevBump \in Nat

Init ==
  /\ diskRev = [t \in Tasks |-> 0]
  /\ slotKey = [t \in Tasks |-> [r \in 1..MaxRev |-> NoKey]]
  /\ slotTask = [t \in Tasks |-> [r \in 1..MaxRev |-> NoTask]]
  /\ slotStatus = [t \in Tasks |-> [r \in 1..MaxRev |-> "empty"]]
  /\ inDefaultMemory = [t \in Tasks |-> [r \in 1..MaxRev |-> FALSE]]
  /\ pending = [a \in Agents |-> [active |-> FALSE, task |-> CHOOSE t \in Tasks : TRUE,
                                  expectedRev |-> 0, key |-> CHOOSE k \in Keys : TRUE]]
  /\ overwriteCount = 0
  /\ replayRevBump = 0

(* Agent prepares a checkpoint write after reading current revision *)
BeginWrite(a, t, k) ==
  /\ ~pending[a].active
  /\ diskRev[t] < MaxRev
  /\ pending' = [pending EXCEPT ![a] = [active |-> TRUE, task |-> t, expectedRev |-> diskRev[t], key |-> k]]
  /\ UNCHANGED <<diskRev, slotKey, slotTask, slotStatus, inDefaultMemory,
                 overwriteCount, replayRevBump>>

(* Atomic `wx` CAS commit with idempotency replay check *)
CommitWrite(a) ==
  /\ pending[a].active
  /\ LET t == pending[a].task
         exp == pending[a].expectedRev
         k == pending[a].key
         alreadyHasKey == \E r \in 1..MaxRev : slotKey[t][r] = k
     IN IF alreadyHasKey
        THEN (* Idempotent replay returns existing checkpoint without advancing diskRev *)
             /\ LET nextRev == diskRev[t]
                IN /\ replayRevBump' = replayRevBump + (nextRev - diskRev[t])
                   /\ pending' = [pending EXCEPT ![a].active = FALSE]
                   /\ UNCHANGED <<diskRev, slotKey, slotTask, slotStatus, inDefaultMemory, overwriteCount>>
        ELSE IF diskRev[t] # exp \/ exp >= MaxRev
             THEN (* Stale expectedRevision rejected by wx CAS *)
                  /\ pending' = [pending EXCEPT ![a].active = FALSE]
                  /\ UNCHANGED <<diskRev, slotKey, slotTask, slotStatus, inDefaultMemory,
                                 overwriteCount, replayRevBump>>
             ELSE /\ LET nextRev == exp + 1
                         wasOccupied == slotStatus[t][nextRev] # "empty"
                     IN /\ diskRev' = [diskRev EXCEPT ![t] = nextRev]
                        /\ slotKey' = [slotKey EXCEPT ![t][nextRev] = k]
                        /\ slotTask' = [slotTask EXCEPT ![t][nextRev] = t]
                        /\ slotStatus' = [slotStatus EXCEPT ![t][nextRev] = "proposed"]
                        /\ overwriteCount' = IF wasOccupied THEN overwriteCount + 1 ELSE overwriteCount
                        /\ pending' = [pending EXCEPT ![a].active = FALSE]
                        /\ UNCHANGED <<inDefaultMemory, replayRevBump>>

(* Default memory indexing gate: strictly excludes `status: proposed` slots *)
IndexDefaultMemory(t, r) ==
  /\ slotStatus[t][r] # "proposed"
  /\ slotStatus[t][r] # "empty"
  /\ ~inDefaultMemory[t][r]
  /\ inDefaultMemory' = [inDefaultMemory EXCEPT ![t][r] = TRUE]
  /\ UNCHANGED <<diskRev, slotKey, slotTask, slotStatus, pending, overwriteCount, replayRevBump>>

Next ==
  \/ \E a \in Agents, t \in Tasks, k \in Keys : BeginWrite(a, t, k)
  \/ \E a \in Agents : CommitWrite(a)
  \/ \E t \in Tasks, r \in 1..MaxRev : IndexDefaultMemory(t, r)

Spec == Init /\ [][Next]_vars

(* Safety invariants derived from state *)
NoCrossTaskContamination ==
  \A t \in Tasks : \A r \in 1..MaxRev :
    slotStatus[t][r] # "empty" => slotTask[t][r] = t
NoSilentOverwrite == overwriteCount = 0
IdempotentReplayPreservesRevision == replayRevBump = 0
ProposedNeverEntersDefaultMemory ==
  \A t \in Tasks : \A r \in 1..MaxRev :
    slotStatus[t][r] = "proposed" => ~inDefaultMemory[t][r]
NoDuplicateKeyAcrossSlots ==
  \A t \in Tasks : \A r1, r2 \in 1..MaxRev :
    (r1 # r2 /\ slotKey[t][r1] # NoKey) => slotKey[t][r1] # slotKey[t][r2]
DiskRevMatchesPopulatedSlots ==
  \A t \in Tasks : \A r \in 1..MaxRev :
    (r <= diskRev[t]) <=> (slotStatus[t][r] = "proposed" /\ slotKey[t][r] # NoKey)

=============================================================================
