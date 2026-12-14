import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { GpuiHost } from "effect-gpui";
import { Focus } from "../client/model.ts";
import { makeBoard, Message } from "../client/view.ts";
import type { Task } from "../rpc.ts";
import { click, find } from "./controls.ts";

const rows: ReadonlyArray<Task> = [
  { id: 1, title: "First", stage: "Backlog", priority: "Low", label: "Design" },
  { id: 2, title: "Last", stage: "Done", priority: "Low", label: "Feature" },
  { id: 3, title: "Second", stage: "Backlog", priority: "Medium", label: "Bug" },
];

function mount() {
  const targets: Array<typeof Focus.Type> = [];
  const scope = Scope.makeUnsafe();
  const board = makeBoard(Atom.make(AsyncResult.success(rows)));

  const { root, container } = Effect.runSync(
    GpuiHost.mount(board, {}, { notify: () => {}, onEmit: (target) => targets.push(target) }).pipe(
      Scope.provide(scope),
    ),
  );

  return {
    root,
    container,
    targets,
    key: (key: string) => root.send(Message.Key({ key })),
    [Symbol.asyncDispose]: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

test("title bar is draggable and keyboard selection follows visual order across empty columns", async () => {
  await using view = mount();
  const { root, container, key } = view;
  const bar = container.children[0]!.children[0]!;
  expect(bar.props.window_control_area).toBe("drag");
  key("j");
  key("down");
  expect(root.model()?.selected).toBe(3);
  key("right");
  expect(root.model()?.selected).toBe(2);
  key("v");
  expect(root.model()?.list).toBe(true);
  key("enter");
  expect(root.model()?.editor?.title).toBe("Last");
  key("escape");
  key("delete");
  expect(root.model()?.deleting).toBe(true);
  key("escape");
  expect(root.model()?.deleting).toBe(false);
});

test("typing shortcuts cannot change the underlying board while editing", async () => {
  await using view = mount();
  const { root, key } = view;
  key("c");
  root.send(Message.Draft({ title: "Draft" }));
  for (const chord of ["v", "j", "2", "delete", "?"]) key(chord);
  expect(root.model()?.editor?.title).toBe("Draft");
  expect(root.model()?.list).toBe(false);
  expect(root.model()?.help).toBe(false);
  expect(root.model()?.selected).toBeNull();
  root.send(Message.Pick({ field: "label" }));
  key("escape");
  expect(root.model()?.picker).toBeNull();
  expect(root.model()?.editor?.title).toBe("Draft");
  key("escape");
  expect(root.model()?.editor).toBeNull();
});

test("keyboard commands use the filtered view and new issues inherit its label", async () => {
  await using view = mount();
  const { root, key } = view;
  key("[");
  expect(root.model()?.sidebar).toBe(false);
  key("j");
  root.send(Message.Filter({ filter: "Bug" }));
  expect(root.model()?.selected).toBeNull();
  key("j");
  expect(root.model()?.selected).toBe(3);
  key("c");
  expect(root.model()?.editor?.label).toBe("Bug");
  key("escape");
  root.send(Message.Filter({ filter: "Completed" }));
  key("j");
  expect(root.model()?.selected).toBe(2);
  key("c");
  expect(root.model()?.editor?.stage).toBe("Done");
});

test("priority sorting changes keyboard order without changing the query result", async () => {
  await using view = mount();
  const { root, key } = view;
  key("p");
  key("j");
  expect(root.model()?.selected).toBe(3);
  key("down");
  expect(root.model()?.selected).toBe(1);
  expect(rows.map((row) => row.id)).toEqual([1, 2, 3]);
});

test("card gestures distinguish clicks, cancellations and priority-sorted drops", async () => {
  await using view = mount();
  const { root, key } = view;

  const press = Message.Press({
    id: 1,
    start: { x: 100, y: 120 },
    offset: { x: 5, y: 8 },
    width: 250,
  });

  const target = { stage: "Active", beforeId: null } as const;

  root.send(press);
  root.send(Message.Drag({ position: { x: 102, y: 121 }, over: target }));
  expect(root.model()?.drag?.position).toBeNull();
  root.send(Message.Edit({ id: 1 }));
  expect(root.model()?.editor?.title).toBe("First");
  expect(root.model()?.drag).toBeNull();
  key("escape");

  root.send(press);
  root.send(Message.Drag({ position: { x: 390, y: 122 }, over: target }));
  expect(root.model()?.drag?.over).toEqual(target);
  key("escape");
  root.send(Message.Drop({ target }));
  expect(root.model()?.pending).toBe(false);
  expect(root.model()?.drag).toBeNull();

  key("p");
  root.send(press);
  root.send(Message.Drop({ target: { stage: "Backlog", beforeId: null } }));
  expect(root.model()?.pending).toBe(false);
  expect(root.model()?.drag).toBeNull();
  key("v");
  root.send(press);
  expect(root.model()?.drag).toBeNull();
});

test("picker focus preserves native text and canceling deletion restores the draft", async () => {
  await using view = mount();
  const { root, targets, key } = view;
  key("j");
  key("enter");
  root.send(Message.Draft({ title: "Work in progress" }));
  root.send(Message.Stage({ stage: "Active" }));
  root.send(Message.Pick({ field: "priority" }));
  key("escape");
  root.send(Message.Delete());
  key("escape");
  expect(root.model()?.editor?.title).toBe("Work in progress");
  key("escape");

  expect(targets).toEqual([
    Focus.Title({ value: "First" }),
    Focus.Title({}),
    Focus.Title({}),
    Focus.Title({}),
    Focus.Workspace(),
    Focus.Title({ value: "Work in progress" }),
    Focus.Workspace(),
  ]);

  expect(root.model()?.selected).toBe(1);
});

test("sidebar and toolbar share navigation and keep the favorite across remounts", async () => {
  await using view = mount();
  const { container, root, key } = view;

  click(container, "List");
  expect(root.model()?.list).toBe(true);
  await Bun.sleep(0);
  click(container, "Filter by Bug");
  expect(root.model()?.filter).toBe("Bug");
  click(container, "Remove from favorites");
  await Bun.sleep(0);
  expect(find(container, (n) => n.text === "Favorites")).toBeUndefined();
  key("[");
  await Bun.sleep(0);
  key("[");
  await Bun.sleep(0);
  expect(find(container, (n) => n.text === "Favorites")).toBeUndefined();
  click(container, "Add to favorites");
  await Bun.sleep(0);
  expect(find(container, (n) => n.text === "Favorites")).toBeDefined();
});
