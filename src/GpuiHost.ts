import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { type Component, Renderer } from "effect/ui";
import * as Gpui from "./Gpui.ts";

/** Persistent Effect node. Native builders are valid only during a single render. */
export class Node {
  parent: Node | undefined;
  readonly children: Node[] = [];
  readonly attrs = new Map<string, string>();
  readonly props: Record<string, unknown> = Object.create(null);
  events: Renderer.Events | undefined;

  constructor(
    readonly tag: string,
    readonly id: string,
    public text?: string,
  ) {}
}

function remove(node: Node) {
  const parent = node.parent;
  if (!parent) return;

  parent.children.splice(parent.children.indexOf(node), 1);
  node.parent = undefined;
}

function contains(container: Node, node: Node) {
  for (let current: Node | undefined = node; current; current = current.parent) {
    if (current === container) return true;
  }

  return false;
}

export interface Host extends Renderer.Host<Node> {
  readonly container: Node;
}

export function makeHost(notify: () => void): Host {
  const container = new Node("root", "root");
  let nextId = 0;

  return {
    container,
    elements: [Gpui.vocabulary.name],
    controlled: new Set(),
    runsMounts: true,
    createElement: (tag) => new Node(tag, `effect-gpui-${++nextId}`),
    createText: (text) => new Node("#text", "", text),
    setText(node, text) {
      node.text = text;
    },
    setAttr(node, name, value) {
      if (value === undefined) node.attrs.delete(name);
      else node.attrs.set(name, value);
    },
    setProp(node, name, value) {
      if (value === undefined) delete node.props[name];
      else node.props[name] = value;
    },
    insertBefore(parent, node, ref) {
      if (node === ref) return;

      remove(node);

      if (ref === undefined) parent.children.push(node);
      else parent.children.splice(parent.children.indexOf(ref), 0, node);

      node.parent = parent;
    },
    remove,
    parentOf: (node) => node.parent,
    visible: (node) => contains(container, node),
    nextOf(node) {
      const siblings = node.parent?.children;
      return siblings?.[siblings.indexOf(node) + 1];
    },
    setEvents(node, handlers, dispatch, options) {
      node.events = { handlers, dispatch, options };
    },
    commit: notify,
  };
}

export interface Options<Events> {
  readonly notify: () => void;
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly onEmit?: (event: Events) => void;
}

/** A fresh atom registry lives as long as this mount unless the caller supplies one. */
export function mount<Props, Model, Msg, Events, R>(
  component: Component.Members<string, Props, Model, Msg, Events, R, Gpui.Elements, any>,
  props: Component.PropsInput<NoInfer<Props>>,
  options: Options<Events>,
) {
  return Effect.gen(function* () {
    const host = makeHost(options.notify);

    const registry =
      options.registry ??
      (yield* Effect.acquireRelease(
        Effect.sync(() => AtomRegistry.make()),
        (registry) => Effect.sync(() => registry.dispose()),
      ));

    const root = yield* Renderer.mount(component, props, host.container, {
      onEmit: options.onEmit,
    }).pipe(
      Effect.provideService(Renderer.Renderer, { host }),
      Effect.provideService(Gpui.Host, { container: host.container }),
      Effect.provideService(AtomRegistry.AtomRegistry, registry),
    );

    return { root, registry, container: host.container };
  });
}

export interface NativeElement {
  child(child: unknown): unknown;
}

export type Factory = (id: string) => NativeElement;
export type Factories = Readonly<Record<Gpui.Tag, Factory> & Record<string, Factory>>;

function apply(element: NativeElement, method: string, ...args: unknown[]) {
  const fn = Reflect.get(element, method);

  if (typeof fn !== "function" || method in Object.prototype) {
    throw new Error(`Unknown GPUI method: ${method}`);
  }

  Reflect.apply(fn, element, args);
}

/** Rebuild the shell description using fresh builders, including after a theme change. */
export function render(
  container: Node,
  factories: Factories,
  beforeEvent?: () => void,
): NativeElement | string {
  function build(node: Node): NativeElement | string {
    if (node.text !== undefined) return node.text;

    const create = factories[node.tag];

    if (!create || !Object.hasOwn(factories, node.tag))
      throw new Error(`Unknown GPUI element: ${node.tag}`);

    const id = node.attrs.get("id") ?? node.id;
    const element = create(id);

    for (const [name, value] of node.attrs) {
      if (name !== "id") apply(element, name, value);
    }

    for (const [name, value] of Object.entries(node.props)) {
      if (name === "style") {
        for (const [method, arg] of Object.entries(value as Gpui.Style)) {
          if (arg === true) apply(element, method);
          else if (arg !== false && arg !== undefined) apply(element, method, arg);
        }
      } else {
        apply(element, name, value);
      }
    }

    if (node.events) {
      for (const name of Object.keys(node.events.handlers)) {
        const dispatch = (payload: unknown, cx: { stop_propagation(): void }) => {
          const events = node.events;

          if (!events || !Object.hasOwn(events.handlers, name) || !contains(container, node))
            return;

          // The shell bubbles. Effect UI delivers to the innermost handler only.
          cx.stop_propagation();
          beforeEvent?.();
          events.dispatch(name, events.handlers[name], payload);
        };

        if (name === "mouse_down" || name === "mouse_up") {
          apply(element, "on_" + name, "left", dispatch);
        } else {
          apply(element, "on_" + name, dispatch);
        }
      }
    }

    for (const child of node.children) element.child(build(child));

    return element;
  }

  if (container.children.length === 1) return build(container.children[0]!);

  const group = factories.div(container.id);

  for (const child of container.children) group.child(build(child));

  return group;
}
