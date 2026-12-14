import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import type { GpuiHost } from "effect-gpui";
import { AsyncResult, Atom, AtomRegistry, Hydration } from "effect/reactivity";
import { Input, EditorMessage, session } from "../client/editor.ts";
import { Focus } from "../client/model.ts";
import { saving } from "../client/optimistic.ts";
import { makeBoard, Message } from "../client/view.ts";
import type { Change, Task } from "../rpc.ts";
import { mountBoard, click, press, pointer } from "./controls.ts";

const first: Task = { id: 1, title: "First", stage: "Backlog", priority: "Low", label: "Design" };
const second: Task = { ...first, id: 2, title: "Second" };
const original = [first, second];

function texts(node: GpuiHost.Node): string[] {
  return node.text ? [node.text] : node.children.flatMap(texts);
}

function mount(restored?: AtomRegistry.AtomRegistry) {
  const scope = Scope.makeUnsafe();
  const tasks = Atom.make<AsyncResult.AsyncResult<readonly Task[]>>(AsyncResult.success(original));
  const requests: Array<{ payload: typeof Change.Type; finish: (ok: boolean) => void }> = [];

  const mutation = Atom.fn(({ payload }: { payload: typeof Change.Type }) =>
    Effect.gen(function* () {
      const ok = yield* Effect.promise(
        () => new Promise<boolean>((finish) => requests.push({ payload, finish })),
      );
      if (!ok) return yield* Effect.fail("StorageUnavailable" as const);
    }),
  );

  const focus: Array<typeof Focus.Type> = [];
  const board = makeBoard(tasks, mutation);

  const { root, container, registry } = Effect.runSync(
    mountBoard(board, (e) => focus.push(e), restored).pipe(Scope.provide(scope)),
  );

  return {
    requests,
    focus,
    root,
    registry,
    container,
    key: (key: string) => root.send(Message.Key({ key })),
    text: () => texts(container),
    publish: (rows: readonly Task[], waiting = false) =>
      registry.set(tasks, AsyncResult.success(rows, { waiting })),
    [Symbol.asyncDispose]: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

test("a drop starts saving immediately and projects later moves while the first is in flight", async () => {
  await using view = mount();
  press(view.container, 1);
  pointer(view.container, "mouse_up", "Active", null);
  await Bun.sleep(0);

  expect(view.text().indexOf("First")).toBeGreaterThan(view.text().indexOf("In Progress"));
  expect(view.text()).toContain("Saving…");
  expect(view.requests).toHaveLength(1);
  expect(view.requests[0]!.payload).toMatchObject({ id: 1, stage: "Active" });

  press(view.container, 2);
  pointer(view.container, "mouse_up", "Done", null);
  await Bun.sleep(0);

  expect(view.text().indexOf("Second")).toBeGreaterThan(view.text().indexOf("Done"));
  expect(view.requests).toHaveLength(1);

  view.publish([{ ...first, stage: "Active" }, second]);
  view.requests[0]!.finish(true);
  await Bun.sleep(0);
  expect(view.requests[1]?.payload).toMatchObject({ id: 2, stage: "Done" });

  view.publish([
    { ...first, stage: "Active" },
    { ...second, stage: "Done" },
  ]);

  view.requests[1]!.finish(true);
  await Bun.sleep(0);
  expect(view.registry.get(saving)).toBe(false);
});

test("a create appears before the RPC and stays visible until the assigned ID arrives", async () => {
  await using view = mount();
  view.key("c");
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "  Third  " }));
  view.registry.set(Input.atom, EditorMessage.Submit());
  await Bun.sleep(0);
  expect(view.registry.get(session).draft).toBeNull();
  expect(view.text()).toContain("Third");
  expect(view.text()).toContain("Creating…");
  expect(view.focus.at(-1)).toEqual(Focus.Workspace());
  view.publish(original, true);
  view.requests[0]!.finish(true);
  await Bun.sleep(0);
  expect(view.text()).toContain("Third");
  view.publish([...original, { ...first, id: 3, title: "Third" }]);
  await Bun.sleep(0);
  expect(view.text().filter((text) => text === "Third")).toHaveLength(1);
  expect(view.text()).toContain("ENG-3");
  expect(view.registry.get(saving)).toBe(false);
});

test("a failed edit restores the original card, unsaved fields and native title focus", async () => {
  await using view = mount();
  view.root.send(Message.Edit({ id: 1 }));
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "  Renamed  " }));
  await Bun.sleep(0);
  click(view.container, "Change label");
  await Bun.sleep(0);
  click(view.container, "Bug");
  click(view.container, "Change priority");
  await Bun.sleep(0);
  click(view.container, "High");
  view.registry.set(Input.atom, EditorMessage.Submit());
  await Bun.sleep(0);
  expect(view.text()).toContain("Renamed");
  expect(view.text()).toContain("Bug");
  expect(view.text()).not.toContain("First");
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.text()).toContain("First");

  expect(view.registry.get(session).draft).toMatchObject({
    title: "  Renamed  ",
    label: "Bug",
    priority: "High",
  });

  expect(view.focus.at(-1)).toEqual(Focus.Title({ value: "  Renamed  " }));
  expect(view.text()).toContain("Could not save your changes. Try again.");
  view.registry.set(Input.atom, EditorMessage.Submit());
  await Bun.sleep(0);
  view.publish([{ ...first, title: "Renamed", label: "Bug", priority: "High" }, second]);
  view.requests[1]!.finish(true);
  await Bun.sleep(0);
  expect(view.registry.get(saving)).toBe(false);
  expect(view.text()).toContain("Renamed");
  expect(view.text()).not.toContain("Could not save your changes. Try again.");
});

test("failed deletion restores the issue without disturbing a newer editor", async () => {
  await using view = mount();
  view.key("j");
  view.key("delete");
  view.key("enter");
  await Bun.sleep(0);
  expect(view.text()).not.toContain("First");
  expect(view.registry.get(session).deleting).toBeNull();
  view.key("c");
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "Unrelated" }));
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.registry.get(session).draft?.title).toBe("Unrelated");
  expect(view.focus.at(-1)).toEqual(Focus.Title({ value: "" }));
  view.key("escape");
  await Bun.sleep(0);
  expect(view.text()).toContain("First");
  expect(view.text()).toContain("Could not delete ENG-1.");
});

test("rapid drops and keyboard moves are projected in order and survive an earlier failure", async () => {
  await using view = mount();
  press(view.container, 2);
  pointer(view.container, "mouse_up", "Backlog", 1);
  await Bun.sleep(0);
  expect(view.text().indexOf("Second")).toBeLessThan(view.text().indexOf("First"));
  view.key("2");
  view.key("v");
  await Bun.sleep(0);
  expect(view.requests).toHaveLength(1);
  expect(view.text().indexOf("Second")).toBeGreaterThan(view.text().indexOf("In Progress"));
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.requests[1]?.payload).toMatchObject({ _tag: "Move", id: 2, stage: "Active" });
  expect(view.text()).toContain("Could not move ENG-2.");
  expect(view.text().indexOf("Second")).toBeGreaterThan(view.text().indexOf("In Progress"));
  view.publish([first, { ...second, stage: "Active" }]);
  view.requests[1]!.finish(true);
  await Bun.sleep(0);
  expect(view.registry.get(saving)).toBe(false);
  expect(view.root.model()?.list).toBe(true);
  expect(view.text().indexOf("Second")).toBeGreaterThan(view.text().indexOf("In Progress"));
});

test("failed creates leave no phantom cards and the draft can be recovered after other edits", async () => {
  await using view = mount();
  view.key("c");
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "Not saved" }));
  view.registry.set(Input.atom, EditorMessage.Submit());
  view.key("c");
  view.registry.set(Input.atom, EditorMessage.Draft({ title: "Still typing" }));
  await Bun.sleep(0);
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.registry.get(session).draft?.title).toBe("Still typing");
  expect(view.text()).not.toContain("Not saved");
  view.key("escape");
  await Bun.sleep(0);
  expect(view.text()).toContain("Review draft");
  view.root.send(Message.Review());
  expect(view.registry.get(session).draft?.title).toBe("Not saved");
  expect(view.focus.at(-1)).toEqual(Focus.Title({ value: "Not saved" }));
  expect(view.requests).toHaveLength(1);
});

test("reopening the last rejected draft preserves the earlier failure for review", async () => {
  await using view = mount();

  for (const title of ["Earlier", "Latest"]) {
    view.key("c");
    view.registry.set(Input.atom, EditorMessage.Draft({ title }));
    view.registry.set(Input.atom, EditorMessage.Submit());
  }

  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.registry.get(session).draft).toBeNull();
  expect(view.requests).toHaveLength(2);
  view.requests[1]!.finish(false);
  await Bun.sleep(0);
  expect(view.registry.get(session).draft?.title).toBe("Latest");

  view.key("escape");
  await Bun.sleep(0);
  click(view.container, "Review draft");
  expect(view.registry.get(session).draft?.title).toBe("Earlier");
  view.key("escape");
  await Bun.sleep(0);
  expect(view.text()).not.toContain("Review draft");
});

test("a blocked save in one window does not queue or roll back edits in another", async () => {
  await using left = mount();
  await using right = mount();
  press(left.container, 1);
  pointer(left.container, "mouse_up", "Active", null);
  press(right.container, 2);
  pointer(right.container, "mouse_up", "Done", null);
  expect(left.requests).toHaveLength(1);
  expect(right.requests).toHaveLength(1);

  right.publish([first, { ...second, stage: "Done" }]);
  right.requests[0]!.finish(true);
  await Bun.sleep(0);
  expect(left.registry.get(saving)).toBe(true);
  expect(right.registry.get(saving)).toBe(false);

  left.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(left.text()).toContain("Could not move ENG-1.");
  expect(right.text()).not.toContain("Could not move ENG-1.");
  expect(right.text().indexOf("Second")).toBeGreaterThan(right.text().indexOf("Done"));
});

test("a rejected reorder rolls back to the latest confirmed order", async () => {
  await using view = mount();
  press(view.container, 2);
  pointer(view.container, "mouse_up", "Backlog", 1);
  await Bun.sleep(0);
  expect(view.text().indexOf("Second")).toBeLessThan(view.text().indexOf("First"));
  view.publish([{ ...first, title: "Changed elsewhere" }, second]);
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.text()).toContain("Changed elsewhere");
  expect(view.text().indexOf("Changed elsewhere")).toBeLessThan(view.text().indexOf("Second"));
  expect(view.registry.get(saving)).toBe(false);
});

test("reload keeps the current draft and offers interrupted writes in order without replaying them", async () => {
  await using view = mount();

  for (const title of ["First draft", "Queued draft", "Still typing"]) {
    view.key("c");
    view.registry.set(Input.atom, EditorMessage.Draft({ title }));
    if (title !== "Still typing") view.registry.set(Input.atom, EditorMessage.Submit());
  }

  await Bun.sleep(0);
  expect(view.requests).toHaveLength(1);
  const registry = AtomRegistry.make();

  try {
    Hydration.hydrate(registry, Hydration.dehydrate(view.registry));
    await using restored = mount(registry);
    expect(registry.get(session).draft?.title).toBe("Still typing");
    expect(registry.get(saving)).toBe(false);

    for (const title of ["First draft", "Queued draft"]) {
      restored.key("escape");
      await Bun.sleep(0);

      expect(restored.text()).toContain(
        "Save interrupted by reload. Check the latest issues before retrying.",
      );

      click(restored.container, "Review draft");
      expect(registry.get(session).draft?.title).toBe(title);
    }

    expect(restored.requests).toHaveLength(0);
  } finally {
    registry.dispose();
  }
});
