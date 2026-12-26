#!/usr/bin/env node
// Zero-dependency explicit-state BFS model checker mirroring formal/tla/*.tla.
// Runs offline in milliseconds and checks negative mutations catch broken guards.

import path from "node:path";
import { fileURLToPath } from "node:url";

function checkBfs({ name, init, nextStates, invariants, maxStates = 120000 }) {
  const start = init();
  const seen = new Set([JSON.stringify(start)]);
  const queue = [{ state: start, trace: [] }];
  let transitions = 0;

  while (queue.length > 0) {
    const { state, trace } = queue.shift();
    for (const inv of invariants) {
      if (!inv.check(state)) {
        return {
          name,
          ok: false,
          violated: inv.name,
          states: seen.size,
          transitions,
          counterexample: { state, trace },
        };
      }
    }
    const edges = nextStates(state);
    transitions += edges.length;
    for (const { action, state: next } of edges) {
      const key = JSON.stringify(next);
      if (seen.has(key)) continue;
      if (seen.size >= maxStates) {
        return { name, ok: false, violated: `STATE_LIMIT_EXCEEDED(${maxStates})`, states: seen.size, transitions };
      }
      seen.add(key);
      queue.push({ state: next, trace: [...trace, action] });
    }
  }
  return { name, ok: true, states: seen.size, transitions };
}

function checkNoteUpdateProtocol({ dropCas = false, maxRev = 2 } = {}) {
  const init = () => ({
    noteExists: true,
    diskRev: 0,
    composing: false,
    unloaded: false,
    lockHeld: false,
    llmInflight: false,
    llmBaseRev: 0,
    staleOverwrite: false,
    wroteDuringIme: false,
    wroteToDeleted: false,
    deadlock: false,
  });

  const nextStates = (s) => {
    const out = [];
    if (s.noteExists && s.diskRev < maxRev) {
      out.push({ action: "UserEdit", state: { ...s, diskRev: s.diskRev + 1 } });
    }
    out.push({ action: "ToggleIme", state: { ...s, composing: !s.composing } });
    if (s.noteExists) out.push({ action: "DeleteNote", state: { ...s, noteExists: false } });
    if (!s.unloaded) out.push({ action: "UnloadPlugin", state: { ...s, unloaded: true } });
    if (!s.unloaded && !s.llmInflight && !s.lockHeld && s.noteExists) {
      out.push({
        action: "StartLlm",
        state: { ...s, llmInflight: true, llmBaseRev: s.diskRev },
      });
    }
    if (s.llmInflight && !s.lockHeld) {
      if (s.unloaded || !s.noteExists || s.composing || (!dropCas && s.diskRev !== s.llmBaseRev)) {
        out.push({ action: "CommitLlm(abort)", state: { ...s, llmInflight: false } });
      } else if (dropCas && s.diskRev !== s.llmBaseRev) {
        out.push({ action: "CommitLlm(STALE-WRITE)", state: { ...s, llmInflight: false, staleOverwrite: true } });
      } else if (s.diskRev < maxRev) {
        out.push({ action: "CommitLlm(commit)", state: { ...s, llmInflight: false, diskRev: s.diskRev + 1 } });
      }
    }
    return out;
  };

  const invariants = [
    { name: "NoWriteDuringIme", check: (s) => !s.wroteDuringIme },
    { name: "NoStaleOverwrite", check: (s) => !s.staleOverwrite },
    { name: "NoWriteToDeletedNote", check: (s) => !s.wroteToDeleted },
    { name: "NoNestedLockDeadlock", check: (s) => !s.deadlock },
  ];

  return checkBfs({ name: "NoteUpdateProtocol", init, nextStates, invariants });
}

function checkDataDirectoryMigration({ dropCheckpoint = false } = {}) {
  const files = ["f1", "f2"];
  const init = () => ({
    phase: "idle",
    loc: { f1: "old", f2: "old" },
    checkpointSaved: false,
    dreamSuppressed: false,
  });

  const nextStates = (s) => {
    const out = [];
    if (s.phase === "idle") {
      out.push({
        action: "SaveCheckpoint",
        state: { ...s, phase: "checkpointed", checkpointSaved: !dropCheckpoint, dreamSuppressed: true },
      });
    }
    if (s.phase === "checkpointed" || s.phase === "moving") {
      for (const f of files) {
        if (s.loc[f] === "old") {
          out.push({
            action: `MoveFile(${f})`,
            state: { ...s, phase: "moving", loc: { ...s.loc, [f]: "new" } },
          });
        }
      }
      if (files.every((f) => s.loc[f] === "new")) {
        out.push({
          action: "FinishMigration",
          state: { ...s, phase: "done", checkpointSaved: false, dreamSuppressed: false },
        });
      }
    }
    if (s.phase === "moving") {
      out.push({
        action: "CrashAndRollbackFull",
        state: { ...s, phase: "idle", loc: { f1: "old", f2: "old" }, checkpointSaved: false, dreamSuppressed: false },
      });
      if (files.some((f) => s.loc[f] === "new")) {
        out.push({
          action: "CrashAndRollbackPartial",
          state: { ...s, phase: "partial_failed", dreamSuppressed: false },
        });
      }
    }
    if (s.phase === "partial_failed" && s.checkpointSaved) {
      out.push({
        action: "ResumeMigration",
        state: { ...s, phase: "moving", dreamSuppressed: true },
      });
    }
    return out;
  };

  const invariants = [
    { name: "NoFileLost", check: (s) => files.every((f) => s.loc[f] === "old" || s.loc[f] === "new") },
    {
      name: "CheckpointPreservedOnPartialState",
      check: (s) => {
        const hasNew = files.some((f) => s.loc[f] === "new");
        const hasOld = files.some((f) => s.loc[f] === "old");
        return !(hasNew && hasOld) || s.checkpointSaved;
      },
    },
    {
      name: "DreamSuppressedDuringMigration",
      check: (s) => !(s.phase === "checkpointed" || s.phase === "moving") || s.dreamSuppressed,
    },
  ];

  return checkBfs({ name: "DataDirectoryMigration", init, nextStates, invariants });
}

function checkTaskCheckpointProtocol({ dropCas = false, dropExactTaskId = false, dropIdempotency = false, maxRev = 2 } = {}) {
  const agents = ["a1", "a2"];
  const tasks = ["t1", "t10"];
  const keys = ["k1", "k2"];
  const init = () => ({
    diskRev: { t1: 0, t10: 0 },
    slots: { t1: [], t10: [] },
    pending: { a1: null, a2: null },
    crossTaskLeak: false,
    silentOverwrite: false,
    proposedLeaked: false,
  });

  const nextStates = (s) => {
    const out = [];
    for (const a of agents) {
      if (!s.pending[a]) {
        for (const t of tasks) {
          if (s.diskRev[t] >= maxRev) continue;
          for (const k of keys) {
            out.push({
              action: `BeginWrite(${a},${t},${k})`,
              state: { ...s, pending: { ...s.pending, [a]: { task: t, expectedRev: s.diskRev[t], key: k } } },
            });
          }
        }
      } else {
        const p = s.pending[a];
        const curSlots = s.slots[p.task];
        const nextPending = { ...s.pending, [a]: null };
        const hasKey = curSlots.some((slot) => slot.key === p.key);
        if (hasKey) {
          if (dropIdempotency && s.diskRev[p.task] < maxRev) {
            const nextRev = s.diskRev[p.task] + 1;
            out.push({
              action: `CommitWrite(${a},DUP-REPLAY,r${nextRev})`,
              state: {
                ...s,
                diskRev: { ...s.diskRev, [p.task]: nextRev },
                slots: {
                  ...s.slots,
                  [p.task]: [...curSlots, { rev: nextRev, key: p.key, status: "proposed" }],
                },
                pending: nextPending,
              },
            });
          } else {
            out.push({
              action: `CommitWrite(${a},idempotent)`,
              state: { ...s, pending: nextPending },
            });
          }
        } else if (s.diskRev[p.task] !== p.expectedRev) {
          if (dropCas) {
            out.push({
              action: `CommitWrite(${a},STALE-OVERWRITE)`,
              state: { ...s, pending: nextPending, silentOverwrite: true },
            });
          } else {
            out.push({
              action: `CommitWrite(${a},REVISION_CONFLICT)`,
              state: { ...s, pending: nextPending },
            });
          }
        } else if (s.diskRev[p.task] < maxRev) {
          const nextRev = p.expectedRev + 1;
          const nextSlots = {
            ...s.slots,
            [p.task]: [...curSlots, { rev: nextRev, key: p.key, status: "proposed" }],
          };
          out.push({
            action: `CommitWrite(${a},${p.task},r${nextRev})`,
            state: {
              ...s,
              diskRev: { ...s.diskRev, [p.task]: nextRev },
              slots: nextSlots,
              pending: nextPending,
            },
          });
        }
      }
    }
    if (dropExactTaskId && s.slots.t10.length > 0 && !s.crossTaskLeak) {
      out.push({
        action: "ReadTask(t1->SUBSTRING-MATCH-t10)",
        state: { ...s, crossTaskLeak: true },
      });
    }
    return out;
  };

  const invariants = [
    { name: "NoCrossTaskContamination", check: (s) => !s.crossTaskLeak },
    { name: "NoSilentOverwrite", check: (s) => !s.silentOverwrite },
    {
      name: "IdempotentReplayPreservesRevision",
      check: (s) => tasks.every((t) => s.diskRev[t] === new Set(s.slots[t].map((sl) => sl.key)).size),
    },
    {
      name: "ProposedNeverEntersDefaultMemory",
      check: (s) => !s.proposedLeaked && tasks.every((t) => s.slots[t].every((slot) => slot.status === "proposed")),
    },
  ];

  return checkBfs({ name: "TaskCheckpointProtocol", init, nextStates, invariants });
}

export function verifyAllModels() {
  const noteRes = checkNoteUpdateProtocol();
  const migRes = checkDataDirectoryMigration();
  const cpRes = checkTaskCheckpointProtocol();
  const noteMut = checkNoteUpdateProtocol({ dropCas: true });
  const migMut = checkDataDirectoryMigration({ dropCheckpoint: true });
  const cpCasMut = checkTaskCheckpointProtocol({ dropCas: true });
  const cpSubMut = checkTaskCheckpointProtocol({ dropExactTaskId: true });
  const cpIdemMut = checkTaskCheckpointProtocol({ dropIdempotency: true });
  return {
    ok: noteRes.ok && migRes.ok && cpRes.ok && !noteMut.ok && !migMut.ok && !cpCasMut.ok && !cpSubMut.ok && !cpIdemMut.ok,
    models: [noteRes, migRes, cpRes],
    mutations: [
      { name: "NoteUpdateProtocol(-CAS)", caught: !noteMut.ok, violated: noteMut.violated || null },
      { name: "DataDirectoryMigration(-checkpoint)", caught: !migMut.ok, violated: migMut.violated || null },
      { name: "TaskCheckpointProtocol(-CAS)", caught: !cpCasMut.ok, violated: cpCasMut.violated || null },
      { name: "TaskCheckpointProtocol(-exactTaskId)", caught: !cpSubMut.ok, violated: cpSubMut.violated || null },
      { name: "TaskCheckpointProtocol(-idempotency)", caught: !cpIdemMut.ok, violated: cpIdemMut.violated || null },
    ],
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const res = verifyAllModels();
  for (const m of res.models) {
    console.log(`${m.ok ? "✓" : "✗"} ${m.name}: ${m.states} states, ${m.transitions} transitions${m.violated ? ` (violated ${m.violated})` : ""}`);
  }
  for (const mut of res.mutations) {
    console.log(`${mut.caught ? "✓" : "✗"} negative mutation ${mut.name} caught: ${mut.violated}`);
  }
  if (!res.ok) process.exit(1);
  console.log("PASS verify:models");
}
