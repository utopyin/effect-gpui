import { Effect, Exit, Scope } from "effect";
import { AtomRegistry } from "effect/reactivity";
import type { Component } from "effect/ui";
import type * as Gpui from "./Gpui.ts";
import * as GpuiHost from "./GpuiHost.ts";
import { hotState } from "./hot.ts";
import { runtime, session, type Application } from "./native.ts";

declare const __EFFECT_GPUI_HOT__: boolean;

export interface AppOptions<Events> {
  /** Share atoms with code outside the view. A fresh registry by default. */
  readonly registry?: AtomRegistry.AtomRegistry;
  /** Receives the root component's emitted events. */
  readonly onEmit?: (event: Events) => void;
  readonly onDispose?: () => void;
}

/** The app window, for what the view can't say declaratively. */
export interface AppWindow {
  /** Gives the keyboard to the element with this `.id(...)` after the pending render. */
  focus(id: string): void;
}

type Setup<Model, Msg, Events> =
  | AppOptions<Events>
  | ((
      send: (message: Msg) => void,
      restored: Model | undefined,
      window: AppWindow,
    ) => AppOptions<Events>);

type Root<Props, Model, Msg, Events> = Component.Members<
  string,
  Props,
  Model,
  Msg,
  Events,
  AtomRegistry.AtomRegistry | Gpui.Host,
  Gpui.Elements,
  any
>;

/** What `app` returns: the root component and how to mount it. */
export interface AppDefinition<Props, Model, Msg, Events> {
  readonly component: Root<Props, Model, Msg, Events>;
  readonly props: Exclude<Component.PropsInput<Props>, Effect.Effect<Props>>;
}

/**
 * Registers the window's root component with effect-gpui-host. Default-export
 * the result from the app's entry module.
 *
 * `setup` runs once per mount, before the first render. It receives `send`,
 * which delivers a message to the root, the Model a hot reload restored, and
 * the window.
 */
export function app<Props, Model, Msg, Events>(
  component: Root<Props, Model, Msg, Events>,
  props: Exclude<Component.PropsInput<Props>, Effect.Effect<Props>>,
  setup: Setup<Model, Msg, Events> = {},
): AppDefinition<Props, Model, Msg, Events> {
  if (runtime) runtime.app = application(component, props, setup, runtime.commit);
  return { component, props };
}

function application<Props, Model, Msg, Events>(
  component: Root<Props, Model, Msg, Events>,
  props: Exclude<Component.PropsInput<Props>, Effect.Effect<Props>>,
  setup: Setup<Model, Msg, Events>,
  send: (json: string) => void,
): Application {
  let scope: Scope.Closeable | undefined;
  let host: GpuiHost.Host | undefined;
  // Saves the hot reload snapshot. Teardown must not overwrite the last one.
  let save: (() => void) | undefined;

  const self: Application = {
    disposed: false,

    start() {
      scope = Scope.makeUnsafe();

      const hot =
        typeof __EFFECT_GPUI_HOT__ !== "undefined" && __EFFECT_GPUI_HOT__
          ? hotState<Model, Props>(session, component.definition, component.model, props as Props)
          : undefined;
      const restored = hot?.model;
      let deliver: ((message: Msg) => void) | undefined;

      const { onDispose, ...options } =
        typeof setup === "function"
          ? setup((message) => deliver?.(message), restored, { focus: (id) => host?.focus(id) })
          : setup;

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
          registry,
          onCommit: (commit) => {
            save?.();
            send(JSON.stringify(commit));
          },
        });
      });

      try {
        const mount = Effect.runSync(Scope.provide(scope)(mounted));

        host = mount.host;
        deliver = mount.root.send;

        if (hot) {
          save = () => hot.save(mount.root.model(), mount.registry);
          save();
        }
      } catch (error) {
        Effect.runFork(Scope.close(scope, Exit.die(error)));
        throw error;
      }
    },

    dispatch(json) {
      host?.dispatch(JSON.parse(json));
    },

    dispose() {
      host = undefined;
      save = undefined;
      const closing = scope;

      scope = undefined;

      if (!closing) {
        self.disposed = true;
        return;
      }

      Effect.runPromise(Scope.close(closing, Exit.void)).then(
        () => (self.disposed = true),
        (error) => {
          console.error("Disposing the application failed:", error);
          self.disposed = true;
        },
      );
    },
  };

  return self;
}
