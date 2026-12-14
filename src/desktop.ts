import { Option, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { UiAtom } from "effect/ui";
import * as Native from "effect-gpui-desktop";

// Desktop integration for apps run by effect-gpui-host. Every capability is a
// shared atom, so a component composes it the way it composes any other state:
// list it in `reads`, map changes to messages with `onChange`, write it with
// `$.run(Key.set(value))`, and give it a value in a Story with `.shared`.
// A capability is held while some component reads it.

type Listener = (event: Native.DesktopEvent) => void;

const listeners = new Set<Listener>();
let subscription: number | undefined;

// One host subscription per application generation, open while anything
// listens. Closing it on the last `stop` settles the pending `next_event`, so a
// reload or an unmount leaves no reader behind to take the next event.
async function pump(id: number) {
  while (subscription === id) {
    let event: Native.DesktopEvent;

    try {
      event = await Native.next_event(id);
    } catch {
      return;
    }

    for (const listener of listeners) listener(event);
  }
}

function listen(listener: Listener) {
  listeners.add(listener);

  if (subscription === undefined) {
    subscription = Native.subscribe();
    void pump(subscription);
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0 && subscription !== undefined) {
      const id = subscription;
      subscription = undefined;
      Native.unsubscribe(id);
    }
  };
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

      return Native.is_visible();
    },
    (ctx, visible: boolean) => {
      ctx.setSelf(visible);

      if (visible) Native.show();
      else Native.hide();
    },
  ),
  { name: "Desktop.Visible", schema: Schema.Boolean },
);

const presses = Atom.family((accelerator: string) =>
  Atom.readable((get) => {
    const id = Native.register_hotkey(accelerator);
    let count = Option.getOrElse(get.self<number>(), () => 0);

    const stop = listen((event) => {
      if (event.type === "hotkey" && event.id === id && event.state === "pressed") {
        get.setSelf(++count);
      }
    });

    get.addFinalizer(() => {
      stop();
      Native.unregister_hotkey(id);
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
