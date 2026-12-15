import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { type Component, Renderer } from "effect/ui";
import * as Gpui from "./Gpui.ts";

/** A node Effect UI keeps. Its record crosses to the native host on commit. */
export class Node {
  parent: Node | undefined;
  readonly children: Node[] = [];
  readonly attrs = new Map<string, string>();
  readonly props: Record<string, unknown> = Object.create(null);
  events: Renderer.Events | undefined;
  /** The latest input revision a native control reported. */
  rev: number | undefined;

  readonly tag: string;
  readonly id: number;
  text?: string;

  constructor(tag: string, id: number, text?: string) {
    this.tag = tag;
    this.id = id;
    this.text = text;
  }
}

type Json =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<Json>
  | { readonly [key: string]: Json };

/** A node's full state, as the native host stores it. */
export interface NodeRecord {
  readonly id: number;
  readonly tag: string;
  readonly text?: string;
  readonly style: Readonly<Record<string, Json>>;
  readonly props: Readonly<Record<string, Json>>;
  readonly events: ReadonlyArray<string>;
  readonly children: ReadonlyArray<number>;
  readonly rev?: number;
}

export type Request =
  | { readonly type: "focus"; readonly node: number }
  | { readonly type: "focus_next" }
  | { readonly type: "focus_previous" };

/** One Effect UI flush: the records of every node it touched. */
export interface Commit {
  /** The first commit of a mount. The host forgets every earlier node. */
  readonly reset?: boolean;
  /** The root's children, when they changed. */
  readonly root?: ReadonlyArray<number>;
  readonly upsert: ReadonlyArray<NodeRecord>;
  readonly drop: ReadonlyArray<number>;
  readonly requests: ReadonlyArray<Request>;
}

/** A native event for a node's handler. */
export interface NativeEvent {
  readonly node: number;
  readonly name: string;
  readonly payload?: unknown;
  /** For controlled inputs, the revision the edit produced. */
  readonly rev?: number;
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

const warned = new Set<string>();

function json(value: unknown, where: string): Json | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;

  if (Array.isArray(value)) {
    return value.map((item) => json(item, where) ?? null);
  }

  if (typeof value === "object") {
    const out: Record<string, Json> = {};

    for (const [key, item] of Object.entries(value)) {
      const encoded = json(item, `${where}.${key}`);
      if (encoded !== undefined) out[key] = encoded;
    }

    return out;
  }

  if (!warned.has(where)) {
    warned.add(where);

    console.warn(
      `[effect-gpui] ${where} holds a ${typeof value}, which can't reach the native host`,
    );
  }

  return undefined;
}

export interface Host extends Renderer.Host<Node> {
  readonly container: Node;
  /** Delivers a native event to the node's handler. */
  dispatch(event: NativeEvent): void;
  /** Asks the host to move the keyboard on the next commit. */
  request(request: Request): void;
  /**
   * Gives the keyboard to the element with this `.id(...)` once the pending
   * render lands, so a handler can focus an element its own update creates.
   */
  focus(id: string): void;
}

/**
 * The Effect UI host for a native window. It keeps the tree Effect UI needs
 * to answer synchronously, marks what each flush touched, and at the flush's
 * `commit` sends the records of those nodes, plus every node the native side
 * hasn't seen, to `onCommit`.
 */
export function makeHost(onCommit: (commit: Commit) => void): Host {
  const container = new Node("root", 0);
  const live = new Map<number, Node>();
  const sent = new Set<number>();
  const dirty = new Set<Node>();
  const removed = new Set<Node>();
  let requests: Request[] = [];
  let focusing: string | undefined;
  let rootChanged = true;
  let first = true;
  // Each hot reload numbers nodes in a new range, so a native event for the
  // previous tree can't reach a node of this one.
  let nextId = (globalThis.__runtime?.session ?? 0) * 2 ** 32;

  const touch = (node: Node) => {
    if (node === container) rootChanged = true;
    else dirty.add(node);
  };

  function record(node: Node): NodeRecord {
    const props: Record<string, Json> = {};

    for (const [name, value] of node.attrs) props[name] = value;

    for (const [name, value] of Object.entries(node.props)) {
      if (name === "style") continue;
      const encoded = json(value, `${node.tag}.${name}`);
      if (encoded !== undefined) props[name] = encoded;
    }

    const style = (json(node.props.style, `${node.tag}.style`) ?? {}) as Record<string, Json>;

    return {
      id: node.id,
      tag: node.tag,
      ...(node.text !== undefined && { text: node.text }),
      style: typeof style === "object" && !Array.isArray(style) ? style : {},
      props,
      events: node.events ? Object.keys(node.events.handlers) : [],
      children: node.children.map((child) => child.id),
      ...(node.rev !== undefined && { rev: node.rev }),
    };
  }

  function commit() {
    const upsert: NodeRecord[] = [];
    const emitted = new Set<Node>();

    const emit = (node: Node) => {
      if (emitted.has(node)) return;

      emitted.add(node);
      live.set(node.id, node);
      sent.add(node.id);
      upsert.push(record(node));
    };

    // A node the native side hasn't seen brings its whole subtree.
    const reach = (node: Node) => {
      if (!sent.has(node.id) || dirty.has(node)) emit(node);
      for (const child of node.children) reach(child);
    };

    for (const node of dirty) {
      if (!contains(container, node)) continue;
      emit(node);
      for (const child of node.children) reach(child);
    }

    let root: number[] | undefined;

    if (rootChanged) {
      root = container.children.map((child) => child.id);
      for (const child of container.children) reach(child);
    }

    if (focusing !== undefined) {
      const target = findById(container, focusing);
      focusing = undefined;
      if (target) requests.push({ type: "focus", node: target.id });
    }

    const drop: number[] = [];

    const forget = (node: Node) => {
      if (sent.delete(node.id)) drop.push(node.id);
      live.delete(node.id);
      for (const child of node.children) forget(child);
    };

    for (const node of removed) {
      if (!contains(container, node)) forget(node);
    }

    const out: Commit = {
      ...(first && { reset: true }),
      ...(root && { root }),
      upsert,
      drop,
      requests,
    };

    first = false;
    rootChanged = false;
    dirty.clear();
    removed.clear();
    requests = [];

    if (out.reset || out.root || upsert.length > 0 || drop.length > 0 || out.requests.length > 0) {
      onCommit(out);
    }
  }

  return {
    container,
    elements: [Gpui.vocabulary.name],
    controlled: new Set(["value", "checked"]),
    runsMounts: true,
    createElement(tag) {
      const node = new Node(tag, ++nextId);
      dirty.add(node);
      return node;
    },
    createText(text) {
      const node = new Node("#text", ++nextId, text);
      dirty.add(node);
      return node;
    },
    setText(node, text) {
      if (node.text === text) return;
      node.text = text;
      touch(node);
    },
    setAttr(node, name, value) {
      if (value === undefined) node.attrs.delete(name);
      else node.attrs.set(name, value);

      touch(node);
    },
    setProp(node, name, value) {
      // `.focused(true)` asks for the keyboard when it turns on.
      if (name === "focused" && value === true && node.props.focused !== true) {
        requests.push({ type: "focus", node: node.id });
      }

      if (value === undefined) delete node.props[name];
      else node.props[name] = value;

      touch(node);
    },
    insertBefore(parent, node, ref) {
      if (node === ref) return;

      if (node.parent) touch(node.parent);

      remove(node);

      if (ref === undefined) parent.children.push(node);
      else parent.children.splice(parent.children.indexOf(ref), 0, node);

      node.parent = parent;
      removed.delete(node);
      touch(parent);
    },
    remove(node) {
      if (node.parent) touch(node.parent);
      remove(node);
      removed.add(node);
    },
    parentOf: (node) => node.parent,
    visible: (node) => contains(container, node),
    nextOf(node) {
      const siblings = node.parent?.children;
      return siblings?.[siblings.indexOf(node) + 1];
    },
    setEvents(node, handlers, dispatch, options) {
      const before = node.events ? Object.keys(node.events.handlers).join() : "";
      node.events = { handlers, dispatch, options };
      if (Object.keys(handlers).join() !== before) touch(node);
    },
    commit,
    dispatch(event) {
      const node = live.get(event.node);

      if (!node || !contains(container, node)) return;

      if (event.rev !== undefined) {
        node.rev = event.rev;
        // Effect UI doesn't patch an edit the Model didn't follow. Send the
        // record again after the event's flush, a microtask away, so the
        // native input returns to the Model's value.
        touch(node);
        setTimeout(commit, 0);
      }

      const events = node.events;

      if (!events || !Object.hasOwn(events.handlers, event.name)) return;

      events.dispatch(event.name, events.handlers[event.name], event.payload ?? null);
    },
    request(request) {
      requests.push(request);
      commit();
    },
    focus(id) {
      // The render a handler schedules commits first. Commit on our own
      // when the handler changed nothing.
      if (focusing === undefined) setTimeout(() => focusing !== undefined && commit(), 0);
      focusing = id;
    },
  };
}

function findById(node: Node, id: string): Node | undefined {
  if (node.attrs.get("id") === id) return node;

  for (const child of node.children) {
    const found = findById(child, id);
    if (found) return found;
  }

  return undefined;
}

export interface Options<Events> {
  /** Receives every commit. */
  readonly onCommit: (commit: Commit) => void;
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
    const host = makeHost(options.onCommit);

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

    return { root, registry, host, container: host.container };
  });
}

/** The node table a sequence of commits builds, as the native host keeps it. */
export class Mirror {
  readonly nodes = new Map<number, NodeRecord>();
  root: ReadonlyArray<number> = [];

  apply(commit: Commit) {
    if (commit.reset) this.nodes.clear();

    for (const id of commit.drop) this.nodes.delete(id);
    for (const record of commit.upsert) this.nodes.set(record.id, record);

    if (commit.root) this.root = commit.root;
  }

  /** The first node matching `test`, depth first. */
  find(test: (record: NodeRecord) => boolean): NodeRecord | undefined {
    const visit = (id: number): NodeRecord | undefined => {
      const record = this.nodes.get(id);
      if (!record) return undefined;
      if (test(record)) return record;

      for (const child of record.children) {
        const found = visit(child);
        if (found) return found;
      }

      return undefined;
    };

    for (const id of this.root) {
      const found = visit(id);
      if (found) return found;
    }

    return undefined;
  }

  /** Every text node under `id`, or under the root. */
  text(id?: number): string {
    const visit = (id: number): string => {
      const record = this.nodes.get(id);
      if (!record) return "";
      return (record.text ?? "") + record.children.map(visit).join("");
    };

    return (id === undefined ? this.root : [id]).map(visit).join("");
  }
}
