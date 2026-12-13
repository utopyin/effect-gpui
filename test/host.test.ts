import { expect, mock, test } from "bun:test";
import { Effect, Exit, Schema, Scope } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { UiAtom } from "effect/ui";
import { Gpui, GpuiHost } from "../src/index.ts";

// Like GPUI, each render allocates new builders. Preserve callbacks so the
// tests exercise the native boundary and Effect's actual message dispatcher.
class Element {
  children: Array<GpuiHost.NativeElement | string> = [];
  click?: (event: unknown, cx: { stop_propagation(): void }) => void;
  constructor(readonly id: string) {}
  child(child: GpuiHost.NativeElement | string) {
    this.children.push(child);
  }
  on_click(handler: Element["click"]) {
    this.click = handler;
  }
  on_mouse_down = mock((_button: string, _handler: Element["click"]) => {});
  on_mouse_move = mock((_handler: Element["click"]) => {});
  on_mouse_up = mock((_button: string, _handler: Element["click"]) => {});
  bg = mock();
  items_center = mock();
  disabled = mock();
  tooltip = mock();
}

const create = (id: string) => new Element(id);

const factories = {
  div: create,
  row: create,
  column: create,
  button: create,
  link: create,
  checkbox: create,
  switch: create,
  radio: create,
  toggle: create,
};

function render(container: GpuiHost.Node) {
  const element = GpuiHost.render(container, factories);
  if (!(element instanceof Element)) throw new Error("Expected an element");
  return element;
}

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

function mountCounter(registry?: AtomRegistry.AtomRegistry) {
  const scope = Scope.makeUnsafe();
  const notify = mock(() => {});

  const mounted = Effect.runSync(
    GpuiHost.mount(Counter, {}, { notify, registry }).pipe(Scope.provide(scope)),
  );

  return {
    ...mounted,
    notify,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

test("native clicks dispatch through Effect UI, write the atom and redraw", async () => {
  const { container, registry, notify, close } = mountCounter();
  const first = render(container);

  expect(first.id).toBe("counter");
  expect(first.children).toEqual(["0"]);
  const stop_propagation = mock(() => {});

  notify.mockClear();
  first.click!({ click_count: 2 }, { stop_propagation });
  await Bun.sleep(0);
  expect(stop_propagation).toHaveBeenCalledTimes(1);
  expect(registry.get(value)).toBe(2);
  expect(notify).toHaveBeenCalledTimes(1);
  const next = render(container);

  expect(next).not.toBe(first);
  expect(next.children).toEqual(["2"]);
  await close();
  expect(container.children).toHaveLength(0);
  expect(() => registry.get(value)).toThrow("disposed");
});

test("pointer handlers use GPUI's button and movement signatures", async () => {
  const Pointer = Gpui.component({
    name: "Pointer",
    model: Schema.Finite,
    message: Schema.Finite,
  }).make({
    init: () => 0,
    update: (_, x) => x,
    view: (h) =>
      h.div
        .on("mouse_down", (event) => event.position.x)
        .on("mouse_move", (event) => event.local_position.x)
        .on("mouse_up", (event) => event.position.x),
  });

  const scope = Scope.makeUnsafe();

  try {
    const { root, container } = Effect.runSync(
      GpuiHost.mount(Pointer, {}, { notify: () => {} }).pipe(Scope.provide(scope)),
    );

    const element = render(container);
    const cx = { stop_propagation: mock(() => {}) };
    const [down, press] = element.on_mouse_down.mock.calls[0]!;
    const [move] = element.on_mouse_move.mock.calls[0]!;
    const [up, release] = element.on_mouse_up.mock.calls[0]!;

    expect([down, up]).toEqual(["left", "left"]);
    press!({ position: { x: 12 } }, cx);
    expect(root.model()).toBe(12);
    move!({ local_position: { x: 24 } }, cx);
    expect(root.model()).toBe(24);
    release!({ position: { x: 76 } }, cx);
    expect(root.model()).toBe(76);
    expect(cx.stop_propagation).toHaveBeenCalledTimes(3);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

test("independent mounts isolate atoms unless given the same registry", async () => {
  const registry = AtomRegistry.make();
  const a = mountCounter(registry);
  const b = mountCounter(registry);
  const c = mountCounter();

  a.root.send(3);
  await Bun.sleep(0);
  expect(render(b.container).children).toEqual(["3"]);
  expect(render(c.container).children).toEqual(["0"]);
  await a.close();
  a.notify.mockClear();
  registry.set(value, 9);
  await Bun.sleep(0);
  expect(a.notify).not.toHaveBeenCalled();
  expect(render(b.container).children).toEqual(["9"]);
  await b.close();
  await c.close();
  registry.set(value, 10);
  expect(registry.get(value)).toBe(10);
  registry.dispose();
});

test("keyed moves keep native ids and the new sibling order", async () => {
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

  const scope = Scope.makeUnsafe();

  const { container, root } = Effect.runSync(
    GpuiHost.mount(List, {}, { notify: () => {} }).pipe(Scope.provide(scope)),
  );
  const row = container.children[0]!;
  const [a, b, c] = row.children;

  root.send(true);
  await Bun.sleep(0);
  expect(row.children).toHaveLength(2);
  expect(row.children[0]).toBe(b!);
  expect(row.children[1]).toBe(a!);
  expect(c!.parent).toBeUndefined();

  expect((render(container).children as Element[]).map((child) => child.id)).toEqual([
    b!.id,
    a!.id,
  ]);

  await Effect.runPromise(Scope.close(scope, Exit.void));
});

test("patches replace callbacks and remove obsolete props, attributes and styles", async () => {
  const Button = Gpui.component({
    name: "Button",
    model: Schema.Finite,
    message: Schema.Finite,
  }).make({
    init: () => 0,
    update: (_, n) => n,
    view: (h, n) => {
      const button = h.button(String(n)).on("click", n + 1);

      return n === 0
        ? button
            .attr("tooltip", "Click")
            .prop("disabled", false)
            .style({ bg: "#101010" })
            .style({ items_center: true })
        : button;
    },
  });

  const scope = Scope.makeUnsafe();

  const { container, root } = Effect.runSync(
    GpuiHost.mount(Button, {}, { notify: () => {} }).pipe(Scope.provide(scope)),
  );

  const first = render(container);

  expect(first.bg).toHaveBeenCalledWith("#101010");
  expect(first.items_center).toHaveBeenCalledWith();
  expect(first.disabled).toHaveBeenCalledWith(false);
  expect(first.tooltip).toHaveBeenCalledWith("Click");
  const cx = { stop_propagation() {} };

  first.click!({}, cx);
  await Bun.sleep(0);
  const next = render(container);

  expect(next.children).toEqual(["1"]);
  expect(next.bg).not.toHaveBeenCalled();
  expect(next.disabled).not.toHaveBeenCalled();
  expect(next.tooltip).not.toHaveBeenCalled();
  first.click!({}, cx);
  expect(root.model()).toBe(2);
  await Effect.runPromise(Scope.close(scope, Exit.void));
});

test("custom tags use supplied factories and detached controls ignore late events", async () => {
  const Custom = Gpui.component({
    name: "Custom",
    model: Schema.Boolean,
    message: Schema.Boolean,
  }).make({
    init: () => true,
    update: (_, show) => show,
    view: (h, show) => h.div(show && h.el("custom").on("click", true).children("Show")),
  });

  const scope = Scope.makeUnsafe();

  const { root, container } = Effect.runSync(
    GpuiHost.mount(Custom, {}, { notify: () => {} }).pipe(Scope.provide(scope)),
  );

  expect(() => render(container)).toThrow("Unknown GPUI element: custom");
  const custom = new Element("custom");

  GpuiHost.render(container, { ...factories, custom: () => custom });
  expect(custom.children).toEqual(["Show"]);
  root.send(false);
  await Bun.sleep(0);
  custom.click!({}, { stop_propagation() {} });
  expect(root.model()).toBe(false);
  await Effect.runPromise(Scope.close(scope, Exit.void));
});
