import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { GpuiHost } from "effect-gpui";
import { Focus } from "../client/model.ts";
import { makeBoard, Message } from "../client/view.ts";
import type { Change, Task } from "../rpc.ts";

const first: Task = { id: 1, title: "First", stage: "Backlog", priority: "Low", label: "Design" };
const second: Task = { ...first, id: 2, title: "Second" };
const original = [first, second];

function texts(node: GpuiHost.Node): string[] {
  return node.text ? [node.text] : node.children.flatMap(texts);
}

function mount() {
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

  const { root, container, registry } = Effect.runSync(
    GpuiHost.mount(
      makeBoard(tasks, mutation),
      {},
      { notify: () => {}, onEmit: (e) => focus.push(e) },
    ).pipe(Scope.provide(scope)),
  );

  return {
    requests,
    focus,
    root,
    key: (key: string) => root.send(Message.Key({ key })),
    text: () => texts(container),
    publish: (rows: readonly Task[], waiting = false) =>
      registry.set(tasks, AsyncResult.success(rows, { waiting })),
    [Symbol.asyncDispose]: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

test("a create appears before the RPC and stays visible until the assigned ID arrives", async () => {
  await using view = mount();
  view.key("c");
  view.root.send(Message.Draft({ title: "  Third  " }));
  view.root.send(Message.Submit());
  await Bun.sleep(0);
  expect(view.root.model()?.editor).toBeNull();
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
  expect(view.root.model()?.pending).toBe(false);
});

test("a failed edit restores the original card, unsaved fields and native title focus", async () => {
  await using view = mount();
  view.root.send(Message.Edit({ id: 1 }));
  view.root.send(Message.Draft({ title: "  Renamed  " }));
  view.root.send(Message.Label({ label: "Bug" }));
  view.root.send(Message.Priority({ priority: "High" }));
  view.root.send(Message.Submit());
  await Bun.sleep(0);
  expect(view.text()).toContain("Renamed");
  expect(view.text()).toContain("Bug");
  expect(view.text()).not.toContain("First");
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.text()).toContain("First");

  expect(view.root.model()?.editor).toMatchObject({
    title: "  Renamed  ",
    label: "Bug",
    priority: "High",
  });

  expect(view.focus.at(-1)).toEqual(Focus.Title({ value: "  Renamed  " }));
  expect(view.text()).toContain("Could not save your changes. Try again.");
  view.root.send(Message.Submit());
  await Bun.sleep(0);
  view.publish([{ ...first, title: "Renamed", label: "Bug", priority: "High" }, second]);
  view.requests[1]!.finish(true);
  await Bun.sleep(0);
  expect(view.root.model()?.pending).toBe(false);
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
  expect(view.root.model()?.deleting).toBe(false);
  view.key("c");
  view.root.send(Message.Draft({ title: "Unrelated" }));
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.root.model()?.editor?.title).toBe("Unrelated");
  expect(view.focus.at(-1)).toEqual(Focus.Title({ value: "" }));
  view.key("escape");
  await Bun.sleep(0);
  expect(view.text()).toContain("First");
  expect(view.text()).toContain("Could not delete ENG-1.");
});

test("rapid drops and keyboard moves are projected in order and survive an earlier failure", async () => {
  await using view = mount();
  view.root.send(
    Message.Press({ id: 2, start: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, width: 200 }),
  );
  view.root.send(Message.Drop({ target: { stage: "Backlog", beforeId: 1 } }));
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
  expect(view.root.model()?.pending).toBe(false);
  expect(view.root.model()?.list).toBe(true);
  expect(view.text().indexOf("Second")).toBeGreaterThan(view.text().indexOf("In Progress"));
});

test("failed creates leave no phantom cards and the draft can be recovered after other edits", async () => {
  await using view = mount();
  view.key("c");
  view.root.send(Message.Draft({ title: "Not saved" }));
  view.root.send(Message.Submit());
  view.key("c");
  view.root.send(Message.Draft({ title: "Still typing" }));
  await Bun.sleep(0);
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.root.model()?.editor?.title).toBe("Still typing");
  expect(view.text()).not.toContain("Not saved");
  view.key("escape");
  await Bun.sleep(0);
  expect(view.text()).toContain("Review draft");
  view.root.send(Message.Review());
  expect(view.root.model()?.editor?.title).toBe("Not saved");
  expect(view.focus.at(-1)).toEqual(Focus.Title({ value: "Not saved" }));
  expect(view.requests).toHaveLength(1);
});

test("a rejected reorder rolls back to the latest confirmed order", async () => {
  await using view = mount();
  view.root.send(
    Message.Press({ id: 2, start: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, width: 200 }),
  );
  view.root.send(Message.Drop({ target: { stage: "Backlog", beforeId: 1 } }));
  await Bun.sleep(0);
  expect(view.text().indexOf("Second")).toBeLessThan(view.text().indexOf("First"));
  view.publish([{ ...first, title: "Changed elsewhere" }, second]);
  view.requests[0]!.finish(false);
  await Bun.sleep(0);
  expect(view.text()).toContain("Changed elsewhere");
  expect(view.text().indexOf("Changed elsewhere")).toBeLessThan(view.text().indexOf("Second"));
  expect(view.root.model()?.pending).toBe(false);
});
