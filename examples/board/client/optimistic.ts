import { Effect, Exit, Schema } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { UiAtom } from "effect/ui";
import type { Change, Task } from "../rpc.ts";
import { Write } from "./model.ts";
import { reactivityKeys, type listTasks, type TaskMutation } from "./atoms.ts";

// Project writes in submission order, including ones queued behind the current RPC.
// Negative IDs exist only until Postgres returns the refreshed list.
export function project(rows: ReadonlyArray<Task>, writes: ReadonlyArray<Write>) {
  return writes.reduce((current, { payload }, index) => apply(current, payload, -1 - index), rows);
}

export function apply(
  rows: ReadonlyArray<Task>,
  change: typeof Change.Type,
  temporaryId: number,
): ReadonlyArray<Task> {
  switch (change._tag) {
    case "Create": {
      const { _tag, ...fields } = change;
      return [...rows, { ...fields, id: temporaryId }];
    }
    case "Update": {
      const { _tag, ...task } = change;
      const previous = rows.find((row) => row.id === task.id);
      if (!previous) return rows;

      if (previous.stage === task.stage)
        return rows.map((row) => (row === previous ? { ...row, ...task } : row));

      // An editor stage change clears the position. Postgres sorts unpositioned
      // issues by ID after manually ordered ones, with new issues last.
      const remaining = rows.filter((row) => row !== previous);
      const before = remaining.findIndex(
        (row) =>
          row.stage === task.stage && row.position == null && (row.id > task.id || row.id < 0),
      );

      remaining.splice(before < 0 ? remaining.length : before, 0, task);

      return remaining;
    }
    case "Delete":
      return rows.filter((row) => row.id !== change.id);
    case "Move": {
      const task = rows.find((row) => row.id === change.id);
      if (!task) return rows;

      const remaining = rows.filter((row) => row !== task);
      const before = remaining.findIndex(
        (row) => row.id === change.beforeId && row.stage === change.stage,
      );

      remaining.splice(before < 0 ? remaining.length : before, 0, { ...task, stage: change.stage });
      let position = 0;

      return remaining.map((row) => {
        if (row.stage !== change.stage) return row;
        const index = position++;
        return row.position === index ? row : { ...row, position: index };
      });
    }
  }
}

interface Queue {
  readonly pending: {
    readonly rows: ReadonlyArray<Task>;
    readonly writes: readonly [Write, ...Write[]];
  } | null;
  readonly failures: ReadonlyArray<Write>;
}

// Only recovery data belongs in hot snapshots. Keep the projected rows out of
// the codec entirely, including when a pointer move triggers a snapshot.
const recovery = Atom.make<{ failures: ReadonlyArray<Write> }>({ failures: [] }).pipe(
  Atom.serializable({
    key: "Orbit.Writes",
    schema: Schema.Struct({ failures: Schema.Array(Write) }),
  }),
  Atom.keepAlive,
);

const queue = Atom.writable<Queue, Queue>(
  (get) => ({ pending: null, failures: get.once(recovery).failures }),
  (ctx, next) => {
    const { pending, failures } = next;

    // The server might have committed the head. Offer review, never replay.
    ctx.set(recovery, {
      failures: pending
        ? [...failures, ...pending.writes.map((write) => ({ ...write, interrupted: true }))]
        : failures,
    });

    ctx.setSelf(next);
  },
);

export const saving = Atom.make((get) => get(queue).pending !== null);

export function makeWrites(query: Atom.Atom<Atom.Type<typeof listTasks>>, mutation: TaskMutation) {
  // Only the first enqueue starts a worker. Read the queue again after each
  // request so edits submitted while it was in flight stay in order.
  const drain = Atom.fn((first: Write, get) =>
    Effect.gen(function* () {
      let write = first;

      while (true) {
        const result = yield* Effect.exit(
          get.setResult(mutation, { payload: write.payload, reactivityKeys }),
        );

        const failed = Exit.isFailure(result);

        // Invalidation starts a second request. Keep the projection until it
        // settles. A read failure after commit must never retry the write.
        if (!failed) yield* Effect.exit(get.result(query, { suspendOnWaiting: true }));

        const { pending, failures } = get(queue);
        if (!pending) return null;

        const [, next, ...rest] = pending.writes;
        const remaining = next ? ([next, ...rest] as const) : null;
        const tasks = get(query);

        get.set(queue, {
          failures: failed ? [...failures, write] : failures,
          pending: remaining && {
            rows: tasks._tag === "Success" ? project(tasks.value, remaining) : pending.rows,
            writes: remaining,
          },
        });

        if (!next) return failed && write.draft && write.payload._tag !== "Delete" ? write : null;

        write = next;
      }
    }),
  );

  const state = UiAtom.share(
    Atom.writable(
      (get) => {
        get.mount(drain);
        const tasks = get(query);
        const { pending, failures } = get(queue);

        return {
          tasks: pending ? AsyncResult.success(pending.rows) : tasks,
          saving: !!pending,
          failure: failures[0],
        };
      },
      (ctx, action: Write | { dismiss: Write }) => {
        const { pending, failures } = ctx.get(queue);

        if ("dismiss" in action) {
          ctx.set(queue, { pending, failures: failures.filter((item) => item !== action.dismiss) });
          return;
        }

        const tasks = ctx.get(query);
        const rows = pending?.rows ?? (tasks._tag === "Success" ? tasks.value : []);
        const writes = pending ? ([...pending.writes, action] as const) : ([action] as const);
        ctx.set(queue, {
          failures,
          pending: { rows: apply(rows, action.payload, -writes.length), writes },
        });

        if (!pending) ctx.set(drain, action);
      },
      (refresh) => refresh(query),
    ),
    { name: "Writes" },
  );

  // Only a newly rejected draft may reopen automatically. Older failures
  // and interrupted edits stay available for manual review.
  const rejected = Atom.make((get) => {
    const result = get(drain);
    return result._tag === "Success" && !result.waiting ? result.value : null;
  });

  return {
    state,
    rejected: UiAtom.share(rejected, { name: "Rejected" }),
    enqueue: (write: Write) => state.set(write),
    dismiss: (write: Write) => state.set({ dismiss: write }),
    refresh: state.refresh,
  };
}
