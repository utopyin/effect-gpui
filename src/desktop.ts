import { Effect, Option, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { Command, Component, UiAtom } from "effect/ui";
import { host, runtime, type HostEvent } from "./native.ts";

// Desktop integration. Every capability is a shared atom, so a component
// composes it the way it composes any other state: list it in `reads`, map
// changes to messages with `onChange`, write it with `$.run(Key.set(value))`,
// and give it a value in a Story with `.shared`. A capability is held while
// some component reads it.

function listen(listener: (event: HostEvent) => void) {
  return runtime ? runtime.listen(listener) : () => {};
}

/**
 * Whether the app window is on screen. Writing `true` brings it forward with
 * the keyboard; writing `false` hides it and returns focus to the previous app.
 * Hiding on blur, configured in `defineApp({ desktop })`, updates it too.
 */
export const Visible = UiAtom.share(
  Atom.writable(
    (get) => {
      get.addFinalizer(
        listen((event) => {
          if (event.type === "window") get.setSelf(event.visible);
        }),
      );

      return runtime ? (runtime.call("desktop.isVisible") as boolean) : true;
    },
    (ctx, visible: boolean) => {
      ctx.setSelf(visible);
      host("Desktop.Visible").call(visible ? "desktop.show" : "desktop.hide");
    },
  ),
  { name: "Desktop.Visible", schema: Schema.Boolean },
);

const presses = Atom.family((accelerator: string) =>
  Atom.readable((get) => {
    const id = host("Desktop.hotkey").call("desktop.registerHotkey", [accelerator]) as number;
    let count = Option.getOrElse(get.self<number>(), () => 0);

    const stop = listen((event) => {
      if (event.type === "hotkey" && event.id === id && event.state === "pressed") {
        get.setSelf(++count);
      }
    });

    get.addFinalizer(() => {
      stop();
      runtime?.call("desktop.unregisterHotkey", [id]);
    });

    return count;
  }),
);

const hotkeys = new Map<string, UiAtom.Shared<`Desktop.Hotkey(${string})`, number>>();

/**
 * A system-wide shortcut such as `"cmd+shift+space"`, registered while any
 * component reads it. Its value counts presses, so a reader's `onChange`
 * receives one call per press:
 *
 * ```ts
 * reads: { toggle: { provider: Desktop.hotkey("cmd+shift+space"), onChange: () => "Toggle" } }
 * ```
 */
export function hotkey(accelerator: string) {
  let shared = hotkeys.get(accelerator);

  if (!shared) {
    shared = UiAtom.share(presses(accelerator), {
      name: `Desktop.Hotkey(${accelerator})`,
      schema: Schema.Finite,
    });

    hotkeys.set(accelerator, shared);
  }

  return shared;
}

const windowOp = (name: string) => Effect.sync(() => void runtime?.call(name));

/** Zooms the window to fill the screen, unless it already does. */
export const maximize: Effect.Effect<void> = windowOp("window.maximize");

export const toggleFullscreen: Effect.Effect<void> = windowOp("window.toggleFullscreen");

export const minimize: Effect.Effect<void> = windowOp("window.minimize");

/** Quits the application. */
export const quit: Effect.Effect<void> = windowOp("app.quit");

// The same operations as Commands, for `update`:
// `$.run(Desktop.ToggleFullscreen.make())`.
const command = <const Name extends string>(name: Name, effect: Effect.Effect<void>) =>
  Command.make(name, {}, () => Effect.as(effect, Component.noop));

export const Maximize = command("Desktop.Maximize", maximize);
export const ToggleFullscreen = command("Desktop.ToggleFullscreen", toggleFullscreen);
export const Minimize = command("Desktop.Minimize", minimize);
export const Quit = command("Desktop.Quit", quit);
