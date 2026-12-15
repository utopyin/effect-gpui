import { setTimeout as sleep } from "node:timers/promises";
import { Effect, Exit, Scope } from "effect";
import { AtomRegistry } from "effect/reactivity";
import assert from "node:assert/strict";
import { changeTask, listTasks, reactivityKeys } from "../client/atoms.ts";
import { Input, EditorMessage } from "../client/editor.ts";
import { saving } from "../client/optimistic.ts";
import { Board, Message } from "../client/view.ts";
import { mountBoard, find, click, button, press, pointer } from "./controls.ts";

async function until(description: string, ready: () => boolean) {
  const deadline = Date.now() + 5000;

  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await sleep(10);
  }
}

// A fresh registry forces a read through RPC, independent of the UI's cache.
async function readTasks() {
  const registry = AtomRegistry.make();

  try {
    return await Effect.runPromise(AtomRegistry.getResult(registry, listTasks));
  } finally {
    registry.dispose();
  }
}

const title = `Headless test ${crypto.randomUUID()}`;
const renamed = `${title} updated`;
const scope = Scope.makeUnsafe();
let input = "";

const { container, root, registry } = Effect.runSync(
  mountBoard(Board, (target) => {
    input = target._tag === "Workspace" ? "" : (target.value ?? input);
  }).pipe(Scope.provide(scope)),
);

function card(name: string) {
  let node = find(container, (node) => node.text === name);
  while (node && node.tag !== "button") node = node.parent;
  return node;
}

function inColumn(name: string, stage: string) {
  let node = card(name)?.parent;

  while (node && node.tag !== "row") {
    if (find(node, (child) => child.text === stage)) return true;
    node = node.parent;
  }

  return false;
}

async function key(key: string) {
  root.send(Message.Key({ key }));
  await sleep(0);
}

try {
  await Effect.runPromise(AtomRegistry.getResult(registry, listTasks));
  await until("board", () => !!find(container, (n) => n.text === "Backlog"));

  const draft = async (value: string) => {
    input = value;
    registry.set(Input.atom, EditorMessage.Draft({ title: value }));
    await sleep(0);
  };

  await key("?");
  assert(find(container, (node) => node.text === "Keyboard shortcuts"));
  await key("escape");
  await key("c");
  await draft("  ");
  assert.equal(button(container, "Create issue").props.disabled, true);
  await draft("x".repeat(121));
  assert.equal(button(container, "Create issue").props.disabled, true);
  for (let i = 1; i <= title.length; i++) await draft(title.slice(0, i));
  click(container, "Create issue");
  await until("create", () => !registry.get(saving) && !input && inColumn(title, "Backlog"));
  const issue = card(title)!;
  click(container, issue.attrs.get("accessibility_label")!);
  await until("edit", () => input === title);
  await draft(renamed);
  click(container, "Change priority");
  await sleep(0);
  click(container, "High");
  click(container, "Change label");
  await sleep(0);
  click(container, "Improvement");
  click(container, "Save changes");
  await until("rename", () => !input && !!card(renamed));
  await key("2");
  await until("active", () => !registry.get(saving) && inColumn(renamed, "In Progress"));
  const rows = await readTasks();
  const id = rows.find((task) => task.title === renamed)!.id;
  const done = rows.filter((task) => task.stage === "Done");

  const drop = async (beforeId: number | null) => {
    press(container, id);
    await sleep(0);
    pointer(container, "mouse_move", "Done", beforeId);
    pointer(container, "mouse_up", "Done", beforeId);
    await until("drop", () => !registry.get(saving));
  };

  await drop(done[0]?.id ?? null);
  await until("done", () => inColumn(renamed, "Done"));

  const order = async () =>
    (await readTasks()).filter((row) => row.stage === "Done").map((row) => row.id);

  assert.deepEqual(await order(), [id, ...done.map((row) => row.id)]);

  if (done.length) {
    await drop(null);
    assert.deepEqual(await order(), [...done.map((row) => row.id), id]);
  }

  const saved = (await readTasks()).find((task) => task.title === renamed);

  assert.equal(saved?.stage, "Done");
  assert.equal(saved?.priority, "High");
  assert.equal(saved?.label, "Improvement");
  await key("v");
  assert(card(renamed));
  await key("delete");
  assert(button(container, "Delete issue"));
  await key("escape");
  await key("enter");
  await until("keyboard edit", () => input === renamed);
  click(container, "Delete");
  await until("confirmation", () => !!find(container, (n) => n.text === "Delete issue"));
  click(container, "Delete issue");
  await until("delete", () => !registry.get(saving) && !card(renamed));
  assert(!(await readTasks()).some((task) => task.title === renamed));

  console.log(
    "Issue editing, keyboard navigation, drag ordering, validation, persistence and deletion passed.",
  );
} finally {
  try {
    const tasks = registry.get(listTasks);

    if (tasks._tag === "Success") {
      const leftover = tasks.value.find((task) => task.title === title || task.title === renamed);

      if (leftover) {
        registry.set(changeTask, { payload: { _tag: "Delete", id: leftover.id }, reactivityKeys });

        await Effect.runPromise(
          AtomRegistry.getResult(registry, changeTask, { suspendOnWaiting: true }),
        );
      }
    }
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}
