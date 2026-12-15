import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { expect } from "expect";
import { Effect, Exit, Schema, Scope } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { type Component, UiAtom } from "effect/ui";
import { Gpui, GpuiHost } from "../src/index.ts";

const value = Atom.make(0);
const Count = UiAtom.share(value, { name: "Count", schema: Schema.Finite });

const Counter = Gpui.component({
  name: "Counter",
  model: Schema.Null,
  message: Schema.Finite,
  reads: { count: Count },
}).make({
  init: () => null,
  update: ($, amount) => $.run(Count.set($.reads.count + amount)),
  view: (h) =>
    h.button
      .id("counter")
      .on("click", (event) => event.click_count)
      .children(String(h.reads.count)),
});

/** Mounts a component and mirrors its commits, as the native host would. */
function mountMirrored(
  component: Component.Members<
    string,
    {},
    any,
    any,
    any,
    AtomRegistry.AtomRegistry,
    Gpui.Elements,
    any
  >,
  registry?: AtomRegistry.AtomRegistry,
) {
  const scope = Scope.makeUnsafe();
  const mirror = new GpuiHost.Mirror();
  const commits: GpuiHost.Commit[] = [];

  const mounted = Effect.runSync(
    GpuiHost.mount(
      component,
      {},
      {
        registry,
        onCommit: (commit) => {
          commits.push(commit);
          mirror.apply(commit);
        },
      },
    ).pipe(Scope.provide(scope)),
  );

  const find = (test: (record: GpuiHost.NodeRecord) => boolean) => {
    const record = mirror.find(test);
    if (!record) throw new Error("No such node");
    return record;
  };

  return {
    ...mounted,
    mirror,
    commits,
    find,
    fire: (record: GpuiHost.NodeRecord, name: string, payload?: unknown, rev?: number) =>
      mounted.host.dispatch({ node: record.id, name, payload, rev }),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

const byId = (id: string) => (record: GpuiHost.NodeRecord) => record.props.id === id;

test("the first commit resets the native side and carries every node", async () => {
  const { commits, mirror, close } = mountMirrored(Counter);

  expect(commits).toHaveLength(1);
  expect(commits[0]!.reset).toBe(true);
  expect(mirror.root).toHaveLength(1);

  const button = mirror.find(byId("counter"))!;

  expect(button.tag).toBe("button");
  expect(button.events).toEqual(["click"]);
  expect(mirror.text(button.id)).toBe("0");
  await close();
});

test("native clicks dispatch through Effect UI, write the atom and commit only what changed", async () => {
  const { registry, commits, mirror, find, fire, close } = mountMirrored(Counter);
  const button = find(byId("counter"));

  fire(button, "click", { click_count: 2 });
  await sleep(0);

  expect(registry.get(value)).toBe(2);
  expect(commits).toHaveLength(2);
  // Only the text node changed.
  expect(commits[1]!.upsert.map((record) => record.tag)).toEqual(["#text"]);
  expect(commits[1]!.reset).toBeUndefined();
  expect(mirror.text()).toBe("2");
  await close();
  expect(() => registry.get(value)).toThrow("disposed");
});

test("pointer payloads reach handlers as GPUI sends them", async () => {
  const Pointer = Gpui.component({
    name: "Pointer",
    model: Schema.Finite,
    message: Schema.Finite,
  }).make({
    init: () => 0,
    update: (_, x) => x,
    view: (h) =>
      h.div
        .id("area")
        .on("mouse_down", (event) => event.position.x)
        .on("mouse_move", (event) => event.local_position.x)
        .on("mouse_up", (event) => event.position.x),
  });

  const { root, find, fire, close } = mountMirrored(Pointer);
  const area = find(byId("area"));

  expect(area.events).toEqual(["mouse_down", "mouse_move", "mouse_up"]);
  fire(area, "mouse_down", { position: { x: 12 } });
  expect(root.model()).toBe(12);
  fire(area, "mouse_move", { local_position: { x: 24 } });
  expect(root.model()).toBe(24);
  fire(area, "mouse_up", { position: { x: 76 } });
  expect(root.model()).toBe(76);
  await close();
});

test("independent mounts isolate atoms unless given the same registry", async () => {
  const registry = AtomRegistry.make();
  const a = mountMirrored(Counter, registry);
  const b = mountMirrored(Counter, registry);
  const c = mountMirrored(Counter);

  a.root.send(3);
  await sleep(0);
  expect(b.mirror.text()).toBe("3");
  expect(c.mirror.text()).toBe("0");
  await a.close();
  const before = a.commits.length;

  registry.set(value, 9);
  await sleep(0);
  expect(a.commits).toHaveLength(before);
  expect(b.mirror.text()).toBe("9");
  await b.close();
  await c.close();
  registry.dispose();
});

test("keyed moves keep node ids, reorder children and drop removed nodes", async () => {
  const List = Gpui.component({
    name: "List",
    model: Schema.Boolean,
    message: Schema.Boolean,
  }).make({
    init: () => false,
    update: (_, reverse) => reverse,
    view: (h, reverse) =>
      h.row((reverse ? ["b", "a"] : ["a", "b", "c"]).map((key) => h.div.key(key).children(key))),
  });

  const { root, mirror, commits, close } = mountMirrored(List);
  const row = mirror.nodes.get(mirror.root[0]!)!;
  const [a, b, c] = row.children;

  root.send(true);
  await sleep(0);

  const moved = mirror.nodes.get(row.id)!;

  expect(moved.children).toEqual([b!, a!]);
  expect(commits.at(-1)!.drop).toContain(c!);
  expect(mirror.nodes.has(c!)).toBe(false);
  expect(mirror.text()).toBe("ba");
  await close();
});

test("patches replace props and styles, and stop sending removed ones", async () => {
  const Button = Gpui.component({
    name: "Button",
    model: Schema.Finite,
    message: Schema.Finite,
  }).make({
    init: () => 0,
    update: (_, n) => n,
    view: (h, n) => {
      const button = h
        .button(String(n))
        .id("button")
        .on("click", n + 1);

      return n === 0
        ? button
            .tooltip("Click")
            .disabled(false)
            .style({ bg: "#101010" })
            .style({ items_center: true })
            .hover({ bg: "#202020" })
        : button;
    },
  });

  const { root, mirror, find, fire, close } = mountMirrored(Button);
  const first = find(byId("button"));

  expect(first.style).toEqual({ bg: "#101010", items_center: true });

  expect(first.props).toMatchObject({
    tooltip: "Click",
    disabled: false,
    hover_style: { bg: "#202020" },
  });

  fire(first, "click");
  await sleep(0);
  const next = find(byId("button"));

  expect(mirror.text(next.id)).toBe("1");
  expect(next.style).toEqual({});
  expect(next.props).toEqual({ id: "button" });
  // The handler changed with the Model: a second click sends 2.
  fire(next, "click");
  expect(root.model()).toBe(2);
  await close();
});

test("events for detached nodes are ignored", async () => {
  const Toggle = Gpui.component({
    name: "Toggle",
    model: Schema.Boolean,
    message: Schema.Boolean,
  }).make({
    init: () => true,
    update: (_, show) => show,
    view: (h, show) =>
      h.div(show && h.el("custom").attr("id", "custom").on("click", true).children("Show")),
  });

  const { root, find, fire, mirror, close } = mountMirrored(Toggle);
  const custom = find(byId("custom"));

  expect(custom.tag).toBe("custom");
  root.send(false);
  await sleep(0);
  expect(mirror.nodes.has(custom.id)).toBe(false);
  fire(custom, "click");
  expect(root.model()).toBe(false);
  await close();
});

test("controlled inputs carry the revision they answer and focus requests", async () => {
  const Form = Gpui.component({
    name: "Form",
    model: Schema.Struct({ text: Schema.String, editing: Schema.Boolean }),
    message: Schema.String,
  }).make({
    init: () => ({ text: "", editing: false }),
    // The Model upper-cases and caps what the user types.
    update: (_, text) => ({ text: text.toUpperCase().slice(0, 5), editing: true }),
    view: (h, model) =>
      h.input
        .id("title")
        .value(model.text)
        .placeholder("Title")
        .caretColor("#67DDF0")
        .style({ cursor: "text" })
        .focused(model.editing)
        .on("change", (text) => text),
  });

  const { root, find, fire, commits, close } = mountMirrored(Form);
  const input = find(byId("title"));

  expect(input.tag).toBe("input");
  expect(input.events).toEqual(["change"]);
  expect(input.props.caret_color).toBe("#67DDF0");
  expect(input.style).toEqual({ cursor: "text" });
  expect(input.props).toMatchObject({ value: "", placeholder: "Title", focused: false });

  fire(input, "change", "abcdefg", 1);
  await sleep(0);

  const answered = find(byId("title"));

  expect(root.model().text).toBe("ABCDE");
  expect(answered.props.value).toBe("ABCDE");
  expect(answered.rev).toBe(1);
  expect(commits.at(-1)!.requests).toEqual([{ type: "focus", node: input.id }]);
  await close();
});

test("an input edit the Model rejects goes back to the Model's value", async () => {
  const Capped = Gpui.component({
    name: "Capped",
    model: Schema.String,
    message: Schema.String,
  }).make({
    init: () => "abc",
    // Anything over three characters is refused, so no patch runs.
    update: ($, text) => (text.length > 3 ? $.model : text),
    view: (h, text) =>
      h.input
        .id("capped")
        .value(text)
        .on("change", (next) => next),
  });

  const { root, find, fire, commits, close } = mountMirrored(Capped);
  const input = find(byId("capped"));
  const before = commits.length;

  fire(input, "change", "abcd", 1);
  await sleep(1);

  const echoed = find(byId("capped"));

  expect(root.model()).toBe("abc");
  expect(commits.length).toBe(before + 1);
  expect(echoed.props.value).toBe("abc");
  expect(echoed.rev).toBe(1);
  await close();
});
