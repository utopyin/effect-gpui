import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { app } from "effect-gpui/shell";
import { session } from "../client/editor.ts";
import { setup } from "../client/main.ts";
import { makeBoard } from "../client/view.ts";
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

// Hold each simulated RPC open until the native window renders the optimistic change.
let afterFrame: (() => void) | undefined;
const issues = Atom.make(AsyncResult.success(tasks));

const changes = Atom.fn(({ payload }: { payload: typeof Change.Type }, get) =>
  Effect.gen(function* () {
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          afterFrame = resolve;
        }),
    );

    if (payload._tag !== "Move") throw new Error("Unexpected native fixture mutation");

    const result = get(issues);

    if (result._tag !== "Success") throw new Error("Missing fixture issues");

    const task = result.value.find((row) => row.id === payload.id)!;
    const rows = result.value.filter((row) => row !== task);

    const index =
      payload.beforeId == null ? rows.length : rows.findIndex((row) => row.id === payload.beforeId);

    rows.splice(index, 0, { ...task, stage: payload.stage });
    get.set(issues, AsyncResult.success(rows));
    const order = rows.filter((row) => row.stage === payload.stage).map((row) => row.id);

    afterFrame = () =>
      console.log(`Moved ENG-${payload.id} to ${payload.stage} [${order.join(",")}]`);
  }),
);

const Fixture = makeBoard(issues, changes);

export default app(Fixture, {}, (send, cx, restored) => {
  let dialog: string | undefined;
  let switching = false;

  const input = setup(
    (message) => {
      if (message._tag === "Key" && message.key === "v") switching = true;
      send(message);
    },
    cx,
    restored,
  );
  input.registry.subscribe(session, ({ draft }) => {
    const text = draft?.title;
    if (!text) return;
    if (text === "Immediate") console.log("First characters received");
    if (text === "Immediate again") console.log("Typing after reload");
    if (text === "Immediate again after click") console.log("Typing after click");
    if (text === "Immediate again after click after tab") console.log("Typing after tab");
    if (text.endsWith("threshold.")) console.log("Draft received");
  });

  return {
    ...input,
    elements: {
      ...input.elements,
      column(id: string) {
        if (id === "workspace") {
          const { draft, deleting } = input.registry.get(session);
          const next =
            deleting !== null
              ? "Confirming deletion"
              : draft?.id
                ? `Editing ${draft.title}`
                : undefined;

          if (next !== dialog) cx.timer.after(0, () => console.log(next ?? "Editor closed"));

          dialog = next;

          if (switching) cx.timer.after(0, () => console.log("Layout switched"));

          switching = false;
        }

        if (id === "workspace" && afterFrame) {
          const complete = afterFrame;
          afterFrame = undefined;
          cx.timer.after(0, complete);
        }

        return input.elements.column(id);
      },
    },
    onEmit(target) {
      input.onEmit(target);

      if (target._tag === "Workspace") console.log("Workspace focused");
      else if (target.value === undefined) console.log("Title refocused");
      else if (!target.value) console.log("Creating issue");
    },
  };
});
