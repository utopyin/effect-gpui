import { Effect, Exit, Layer, Scope } from "effect";
import { AtomRegistry } from "effect/reactivity";
import type { Component } from "effect/ui";
import type { AppConfig, Entry } from "./build.ts";
import * as Platform from "./platform.ts";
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

// The build checks the entry requirements before injecting the platform module.
declare const __EFFECT_GPUI_LAYER__: Layer.Layer<unknown, unknown>;
declare const __EFFECT_GPUI_ASYNC__: boolean;

type Framework = AtomRegistry.AtomRegistry | Gpui.Host;
type Root<Props, Model, Msg, Events, R> = Component.Members<
  string,
  Props,
  Model,
  Msg,
  Events,
  R,
  Gpui.Elements,
  any
>;

type Metadata = Pick<AppConfig, "name" | "id" | "version" | "desktop">;

export interface AppDefinition<
  Props,
  Model,
  Msg,
  Events,
  R = Framework,
  P = never,
> extends Metadata {
  readonly component: Root<Props, Model, Msg, Events, R>;
  readonly props: Component.PropsInput<Props, never, P>;
  readonly entry: Entry;
}

/**
 * Declare the source module and root together. The build reads the declaration,
 * while only the host evaluates the props Effect and mounts the component.
 */
export function app<Props, Model, Msg, Events, R, P = never>(
  options: Metadata & {
    readonly main: string;
    readonly component: Root<Props, Model, Msg, Events, R>;
    readonly props: Component.PropsInput<NoInfer<Props>, never, P>;
    readonly setup?: Setup<Model, Msg, Events>;
  },
): Effect.Effect<
  AppDefinition<Props, Model, Msg, Events, R, P>,
  never,
  Platform.Required<Exclude<R, Framework> | P>
> {
  const { main, setup = {}, component, props, ...metadata } = options;

  if (runtime) runtime.app = application(component, props, setup, runtime.commit);

  return Effect.map(Platform.current, (platform) => ({
    ...metadata,
    component,
    props,
    entry: { url: main, platform },
  }));
}

function application<Props, Model, Msg, Events>(
  component: Root<Props, Model, Msg, Events, unknown>,
  input: Component.PropsInput<NoInfer<Props>, never, unknown>,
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
      const current = Scope.makeUnsafe();

      scope = current;

      const mounted = Effect.gen(function* () {
        const props = Effect.isEffect(input) ? yield* input : (input as Props);

        const hot =
          typeof __EFFECT_GPUI_HOT__ !== "undefined" && __EFFECT_GPUI_HOT__
            ? hotState<Model, Props>(session, component.definition, component.model, props)
            : undefined;
        const restored = hot?.model;
        let deliver: ((message: Msg) => void) | undefined;

        const { onDispose, ...options } =
          typeof setup === "function"
            ? setup((message) => deliver?.(message), restored, { focus: (id) => host?.focus(id) })
            : setup;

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

        const mount = yield* GpuiHost.mount(initial, Effect.succeed(props), {
          ...options,
          registry,
          onCommit: (commit) => {
            save?.();
            send(JSON.stringify(commit));
          },
        });

        host = mount.host;
        deliver = mount.root.send;

        if (hot) {
          save = () => hot.save(mount.root.model(), mount.registry);
          save();
        }
      });

      const start = Effect.gen(function* () {
        const services = yield* Layer.build(__EFFECT_GPUI_LAYER__);
        yield* Effect.provide(mounted, services);
      }).pipe(
        Scope.provide(current),
        Effect.onError((cause) => Scope.close(current, Exit.failCause(cause))),
      );

      // The embedded host starts synchronously. Child processes await startup.
      return __EFFECT_GPUI_ASYNC__ ? Effect.runPromise(start) : Effect.runSync(start);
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
