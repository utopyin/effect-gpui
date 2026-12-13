import { Effect, Exit, Scope } from "effect";
import { AtomRegistry } from "effect/reactivity";
import type { Component } from "effect/ui";
import { Button, Checkbox, Link, Radio, Switch, Toggle, h_flex, v_flex } from "gpui-base";
import { type Element, View, div } from "gpui-kit";
import type * as Gpui from "./Gpui.ts";
import * as GpuiHost from "./GpuiHost.ts";
import { hotState } from "./hot.ts";

declare const __EFFECT_GPUI_HOT__: boolean;

// Shell 0.13's QuickJS can enter a callback with a pending native exception.
// Once a function tiers up, QuickJS rejects the next property access with
// "invalid JIT helper state". Catch only our sentinel, never application code.
// The shell also re-enters JS for the queued Effect UI flush.
function resetException() {
  try {
    throw undefined;
  } catch {}
}

function beforeEvent() {
  resetException();
  void Promise.resolve().then(resetException);
}

// Async atom completions can enter Effect UI independently of native inputs.
// Wrap only this view's subscriptions, including when a registry is shared.
function shellRegistry(registry: AtomRegistry.AtomRegistry) {
  const subscribe: AtomRegistry.AtomRegistry["subscribe"] = (atom, listener, options) =>
    registry.subscribe(
      atom,
      (value) => {
        beforeEvent();
        listener(value);
      },
      options,
    );

  return new Proxy(registry, {
    get(target, key) {
      if (key === "subscribe") return subscribe;
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function identified(create: typeof div) {
  return (id: string) => {
    const element = create();
    element.id(id);
    return element;
  };
}

const factories: GpuiHost.Factories = {
  div: identified(div),
  column: identified(v_flex),
  row: identified(h_flex),
  button: (id) => Button.new(id),
  checkbox: (id) => Checkbox.new(id),
  switch: (id) => Switch.new(id),
  link: (id) => Link.new(id),
  radio: (id) => Radio.new(id),
  toggle: (id) => Toggle.new(id),
};

export interface AppContext {
  notify(): void;
  focus_handle(): { focus(): void; is_focused(): boolean; release(): boolean };
  readonly timer: { after(ms: number, run: () => void): unknown };
}

export interface AppView {
  init(props: unknown, cx: AppContext): void;
  render(): GpuiHost.NativeElement | string;
  dispose(): Promise<void>;
}

export interface AppOptions<Events> extends Omit<GpuiHost.Options<Events>, "notify"> {
  /** Additional shell factories for h.el(name), or replacements for built-in tags. */
  readonly elements?: Readonly<Record<string, GpuiHost.Factory>>;
  readonly onDispose?: () => void;
}

/** Default-export the returned class from a GPUI Shell entry module. */
export function app<Props, Model, Msg, Events>(
  component: Component.Members<
    string,
    Props,
    Model,
    Msg,
    Events,
    AtomRegistry.AtomRegistry | Gpui.Host,
    Gpui.Elements,
    any
  >,
  props: Exclude<Component.PropsInput<Props>, Effect.Effect<Props>>,
  setup:
    | AppOptions<Events>
    | ((
        send: (message: Msg) => void,
        cx: AppContext,
        restored: Model | undefined,
      ) => AppOptions<Events>) = {},
): new () => AppView {
  return class extends View {
    declare scope: Scope.Closeable;
    declare container: GpuiHost.Node | undefined;
    declare bindings: GpuiHost.Factories;

    init(_props: unknown, cx: AppContext) {
      this.scope = Scope.makeUnsafe();

      const hot =
        typeof __EFFECT_GPUI_HOT__ !== "undefined" && __EFFECT_GPUI_HOT__
          ? hotState<Model, Props>(
              window.sessionStorage,
              component.definition,
              component.model,
              props as Props,
            )
          : undefined;
      const restored = hot?.model;
      // Retained shell state (e.g. InputState) must be created during init.
      let send: ((message: Msg) => void) | undefined;

      const { elements, onDispose, ...options } =
        typeof setup === "function"
          ? setup(
              (message) => {
                beforeEvent();
                send?.(message);
              },
              cx,
              restored,
            )
          : setup;

      this.bindings = { ...factories, ...elements };
      let save: (() => void) | undefined;

      const notify = () => {
        if (!this.container) return;
        save?.();
        cx.notify();
      };

      const mounted = Effect.gen(function* () {
        if (onDispose) yield* Effect.addFinalizer(() => Effect.sync(onDispose));

        const registry =
          options.registry ??
          (yield* Effect.acquireRelease(
            Effect.sync(() => AtomRegistry.make()),
            (registry) => Effect.sync(() => registry.dispose()),
          ));

        hot?.hydrate(registry);

        // Keep init commands and events, replacing only this mount's initial model.
        const initial =
          restored === undefined
            ? component
            : new Proxy(component, {
                get(target, key, receiver) {
                  if (key === "init")
                    return (props: Props) => ({ ...target.init(props), model: restored });

                  return Reflect.get(target, key, receiver);
                },
              });

        return yield* GpuiHost.mount(initial, props, {
          ...options,
          notify,
          registry: shellRegistry(registry),
        });
      });

      try {
        const { root, container, registry } = Effect.runSync(Scope.provide(this.scope)(mounted));

        this.container = container;
        send = root.send;

        if (hot) {
          save = () => hot.save(root.model(), registry);
          save();
        }
      } catch (error) {
        Effect.runFork(Scope.close(this.scope, Exit.die(error)));
        throw error;
      }
    }

    render() {
      if (!this.container) throw new Error("GPUI view is not mounted");
      return GpuiHost.render(this.container, this.bindings, beforeEvent) as Element | string;
    }

    dispose() {
      this.container = undefined;
      return Effect.runPromise(Scope.close(this.scope, Exit.void));
    }
  };
}
