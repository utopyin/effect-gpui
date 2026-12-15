import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { expect } from "expect";
import { Effect, Exit, Scope } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { Input, EditorMessage, session } from "../client/editor.ts";
import { Focus } from "../client/model.ts";
import { saving } from "../client/optimistic.ts";
import { makeBoard, Message } from "../client/view.ts";
import type { Task } from "../rpc.ts";
import { mountBoard, click, press, pointer, find, button } from "./controls.ts";

const rows: ReadonlyArray<Task> = [
  { id: 1, title: "First", stage: "Backlog", priority: "Low", label: "Design" },
  { id: 2, title: "Last", stage: "Done", priority: "Low", label: "Feature" },
  { id: 3, title: "Second", stage: "Backlog", priority: "Medium", label: "Bug" },
];

function mount() {
  const targets: Array<typeof Focus.Type> = [];
  const scope = Scope.makeUnsafe();
  const board = makeBoard(Atom.make(AsyncResult.success(rows)));

  const { root, container, registry } = Effect.runSync(
    mountBoard(board, (target) => targets.push(target)).pipe(Scope.provide(scope)),
  );

  return {
    root,
    registry,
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
  expect(view.registry.get(session).draft?.title).toBe("Last");
  key("escape");
  key("delete");
  expect(view.registry.get(session).deleting).toBe(2);
  key("escape");
  expect(view.registry.get(session).deleting).toBeNull();
});

test("typing shortcuts cannot change the underlying board while editing", async () => {
  await using view = mount();
  const { root, key } = view;
  key("c");
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "Draft" }));
  for (const chord of ["v", "j", "2", "delete", "?"]) key(chord);
  expect(view.registry.get(session).draft?.title).toBe("Draft");
  expect(root.model()?.list).toBe(false);
  expect(root.model()?.help).toBe(false);
  expect(root.model()?.selected).toBeNull();
  await sleep(0);
  click(view.container, "Change label");
  await sleep(0);
  expect(button(view.container, "Bug")).toBeDefined();
  key("escape");
  await sleep(0);
  expect(find(view.container, (n) => n.attrs.get("accessibility_label") === "Bug")).toBeUndefined();
  expect(view.registry.get(session).draft?.title).toBe("Draft");
  key("escape");
  expect(view.registry.get(session).draft).toBeNull();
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
  expect(view.registry.get(session).draft?.label).toBe("Bug");
  key("escape");
  root.send(Message.Filter({ filter: "Completed" }));
  key("j");
  expect(root.model()?.selected).toBe(2);
  key("c");
  expect(view.registry.get(session).draft?.stage).toBe("Done");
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
  const { container, key } = view;

  const preview = () =>
    find(
      container,
      (node) => (node.props.style as { cursor?: string } | undefined)?.cursor === "grabbing",
    );

  const pressed = () => !!container.children[0]?.events?.handlers.mouse_move;

  press(container, 1);
  await sleep(0);
  pointer(container, "mouse_move", "Active", null, { x: 102, y: 121 });
  await sleep(0);
  expect(pressed()).toBe(true);
  expect(preview()).toBeUndefined();
  click(container, "Edit ENG-1");
  expect(view.registry.get(session).draft?.title).toBe("First");
  await sleep(0);
  expect(pressed()).toBe(false);
  expect(preview()).toBeUndefined();
  key("escape");
  await sleep(0);
  press(container, 1);
  await sleep(0);
  pointer(container, "mouse_move", "Active", null);
  await sleep(0);
  expect(preview()?.props.style).toMatchObject({ left: 385, top: 114, w: 250 });

  expect(button(container, "New issue in Active").parent?.parent?.props.style).toMatchObject({
    bg: "#1B1B29",
  });

  key("escape");
  pointer(container, "mouse_up", "Active", null);
  expect(view.registry.get(saving)).toBe(false);
  await sleep(0);
  expect(pressed()).toBe(false);
  expect(preview()).toBeUndefined();

  key("p");
  await sleep(0);
  press(container, 1);
  pointer(container, "mouse_up", "Backlog", null);
  expect(view.registry.get(saving)).toBe(false);
  await sleep(0);
  expect(pressed()).toBe(false);
  expect(preview()).toBeUndefined();
  key("v");
  await sleep(0);
  expect(button(container, "Edit ENG-1").events?.handlers.mouse_down).toBeUndefined();
});

test("picker focus preserves native text and canceling deletion restores the draft", async () => {
  await using view = mount();
  const { root, targets, key } = view;
  key("j");
  key("enter");
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "Work in progress" }));
  await sleep(0);
  click(view.container, "Active");
  click(view.container, "Change priority");
  key("escape");
  click(view.container, "Delete");
  key("escape");
  expect(view.registry.get(session).draft?.title).toBe("Work in progress");
  key("escape");

  expect(targets).toEqual([
    // Arrow navigation takes the keyboard back to the board.
    Focus.Workspace(),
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
  await sleep(0);
  click(container, "Filter by Bug");
  expect(root.model()?.filter).toBe("Bug");
  click(container, "Remove from favorites");
  await sleep(0);
  expect(find(container, (n) => n.text === "Favorites")).toBeUndefined();
  key("[");
  await sleep(0);
  key("[");
  await sleep(0);
  expect(find(container, (n) => n.text === "Favorites")).toBeUndefined();
  click(container, "Add to favorites");
  await sleep(0);
  expect(find(container, (n) => n.text === "Favorites")).toBeDefined();
});
