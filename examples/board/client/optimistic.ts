import type { Change, Task } from "../rpc.ts";
import type { Write } from "./model.ts";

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

      return remaining.map((row) =>
        row.stage === change.stage ? { ...row, position: position++ } : row,
      );
    }
  }
}
