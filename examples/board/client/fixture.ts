import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { app } from "effect-gpui/app";
import { session } from "./editor.ts";
import { setup } from "./main.ts";
import { makeBoard } from "./view.ts";
import type { Change, Task } from "../rpc.ts";

const tasks: ReadonlyArray<Task> = [
  {
    id: 1,
    title: "Collect early feedback",
    stage: "Backlog",
    label: "Feature",
    priority: "Medium",
  },
  {
    id: 2,
    title: "Polish the keyboard shortcuts",
    stage: "Backlog",
    label: "Improvement",
    priority: "High",
  },
  { id: 3, title: "Review the welcome flow", stage: "Active", label: "Design", priority: "High" },
  {
    id: 4,
    title: "Set up the local workspace",
    stage: "Done",
    label: "Improvement",
    priority: "Medium",
  },
  { id: 5, title: "Add a command menu", stage: "Backlog", label: "Feature", priority: "Low" },
  {
    id: 6,
    title: "Fix focus after closing a dialog",
    stage: "Active",
    label: "Bug",
    priority: "Urgent",
  },
  { id: 7, title: "Refine the empty state", stage: "Active", label: "Design", priority: "Low" },
  {
    id: 8,
    title: "Sync changes across windows",
    stage: "Done",
    label: "Feature",
    priority: "High",
  },
];

const issues = Atom.make(AsyncResult.success(tasks));

const changes = Atom.fn(({ payload: change }: { payload: typeof Change.Type }, get) =>
  Effect.sync(() => {
    if (change._tag !== "Move") throw new Error("Unexpected fixture mutation");

    const payload = change;

    const result = get(issues);

    if (result._tag !== "Success") throw new Error("Missing fixture issues");

    const task = result.value.find((row) => row.id === payload.id)!;
    const rows = result.value.filter((row) => row !== task);

    const index =
      payload.beforeId == null ? rows.length : rows.findIndex((row) => row.id === payload.beforeId);

    rows.splice(index, 0, { ...task, stage: payload.stage });
    get.set(issues, AsyncResult.success(rows));

    return rows.filter((row) => row.stage === payload.stage).map((row) => row.id);
  }).pipe(
    Effect.flatMap((order) =>
      change._tag === "Move"
        ? Effect.log(`Moved ENG-${change.id} to ${change.stage} [${order.join(",")}]`)
        : Effect.void,
    ),
  ),
);

const Fixture = makeBoard(issues, changes);

// The board on fixed issues, with no server. It logs what a native run
// should observe: dialogs, drafts, focus and moves.
export default app({
  name: "Fixture",
  main: import.meta.url,
  component: Fixture,
  props: {},
  setup: (send, restored, window) => {
    const board = setup(send, restored, window);
    let dialog = "Editor closed";

    board.registry.subscribe(session, ({ draft, deleting }) => {
      const next =
        deleting !== null
          ? "Confirming deletion"
          : draft
            ? `Editing ${draft.id === null ? "a new issue" : `ENG-${draft.id}`}`
            : "Editor closed";

      if (next !== dialog) console.log(next);
      dialog = next;
    });

    return {
      ...board,
      onEmit(target) {
        board.onEmit(target);
        console.log(target._tag === "Workspace" ? "Workspace focused" : "Title focused");
      },
    };
  },
});
