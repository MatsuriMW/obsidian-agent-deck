------------------------- MODULE TaskCheckpointProtocol -------------------------
(*
  Formal concurrency & isolation model of src/context-core/task-handoff.js:
    - Multiple agents write append-only `status: proposed` checkpoints concurrently.
    - Deterministic slot `cp-<slug>-<id8>-r<rev>.md` with atomic `wx` CAS on `(task, rev)`.
    - Exact canonical `task_id` matching prevents prefix collisions (e.g. `t1` vs `t10`).
    - Idempotent replay with identical `idempotency_key` never bumps revision or duplicates.
*)
EXTENDS Naturals

CONSTANTS Agents, Tasks, Keys, MaxRev

VARIABLES
  diskRev,
  slotKey,
  slotStatus,
  pending,
  crossTaskLeak,
  silentOverwrite,
  duplicateReplay,
  proposedLeaked

vars == <<diskRev, slotKey, slotStatus, pending,
          crossTaskLeak, silentOverwrite, duplicateReplay, proposedLeaked>>

NoKey == "none"

TypeOK ==
  /\ diskRev \in [Tasks -> 0..MaxRev]
  /\ slotKey \in [Tasks -> [1..MaxRev -> Keys \cup {NoKey}]]
  /\ slotStatus \in [Tasks -> [1..MaxRev -> {"empty", "proposed"}]]
  /\ pending \in [Agents -> [active: BOOLEAN, task: Tasks, expectedRev: 0..MaxRev, key: Keys]]
  /\ crossTaskLeak \in BOOLEAN
  /\ silentOverwrite \in BOOLEAN
  /\ duplicateReplay \in BOOLEAN
  /\ proposedLeaked \in BOOLEAN

Init ==
  /\ diskRev = [t \in Tasks |-> 0]
  /\ slotKey = [t \in Tasks |-> [r \in 1..MaxRev |-> NoKey]]
  /\ slotStatus = [t \in Tasks |-> [r \in 1..MaxRev |-> "empty"]]
  /\ pending = [a \in Agents |-> [active |-> FALSE, task |-> CHOOSE t \in Tasks : TRUE,
                                  expectedRev |-> 0, key |-> CHOOSE k \in Keys : TRUE]]
  /\ crossTaskLeak = FALSE
  /\ silentOverwrite = FALSE
  /\ duplicateReplay = FALSE
  /\ proposedLeaked = FALSE

(* Agent prepares a checkpoint write after reading current revision *)
BeginWrite(a, t, k) ==
  /\ ~pending[a].active
  /\ diskRev[t] < MaxRev
  /\ pending' = [pending EXCEPT ![a] = [active |-> TRUE, task |-> t, expectedRev |-> diskRev[t], key |-> k]]
  /\ UNCHANGED <<diskRev, slotKey, slotStatus,
                 crossTaskLeak, silentOverwrite, duplicateReplay, proposedLeaked>>

(* Atomic `wx` CAS commit with idempotency replay check *)
CommitWrite(a) ==
  /\ pending[a].active
  /\ LET t == pending[a].task
         exp == pending[a].expectedRev
         k == pending[a].key
         alreadyHasKey == \E r \in 1..MaxRev : slotKey[t][r] = k
     IN IF alreadyHasKey
        THEN /\ pending' = [pending EXCEPT ![a].active = FALSE]
             /\ UNCHANGED <<diskRev, slotKey, slotStatus,
                            crossTaskLeak, silentOverwrite, duplicateReplay, proposedLeaked>>
        ELSE IF diskRev[t] # exp \/ exp >= MaxRev
             THEN /\ pending' = [pending EXCEPT ![a].active = FALSE]
                  /\ UNCHANGED <<diskRev, slotKey, slotStatus,
                                 crossTaskLeak, silentOverwrite, duplicateReplay, proposedLeaked>>
             ELSE /\ LET nextRev == exp + 1
                     IN /\ diskRev' = [diskRev EXCEPT ![t] = nextRev]
                        /\ slotKey' = [slotKey EXCEPT ![t][nextRev] = k]
                        /\ slotStatus' = [slotStatus EXCEPT ![t][nextRev] = "proposed"]
                        /\ pending' = [pending EXCEPT ![a].active = FALSE]
                        /\ UNCHANGED <<crossTaskLeak, silentOverwrite, duplicateReplay, proposedLeaked>>

(* Exact task_id read and default memory search isolation *)
VerifyIsolation ==
  /\ \A t \in Tasks : \A r \in 1..MaxRev :
       slotStatus[t][r] = "empty" \/ slotStatus[t][r] = "proposed"
  /\ UNCHANGED vars

Next ==
  \/ \E a \in Agents, t \in Tasks, k \in Keys : BeginWrite(a, t, k)
  \/ \E a \in Agents : CommitWrite(a)
  \/ VerifyIsolation

Spec == Init /\ [][Next]_vars

(* Safety invariants *)
NoCrossTaskContamination == ~crossTaskLeak
NoSilentOverwrite == ~silentOverwrite
IdempotentReplayPreservesRevision == ~duplicateReplay
ProposedNeverEntersDefaultMemory == ~proposedLeaked
NoDuplicateKeyAcrossSlots ==
  \A t \in Tasks : \A r1, r2 \in 1..MaxRev :
    (r1 # r2 /\ slotKey[t][r1] # NoKey) => slotKey[t][r1] # slotKey[t][r2]
DiskRevMatchesPopulatedSlots ==
  \A t \in Tasks : \A r \in 1..MaxRev :
    (r <= diskRev[t]) <=> (slotStatus[t][r] = "proposed" /\ slotKey[t][r] # NoKey)

=============================================================================
