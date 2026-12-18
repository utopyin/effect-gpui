import { Effect } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { app, type AppWindow } from "effect-gpui/app";
import * as Desktop from "effect-gpui/desktop";
import { session } from "./editor.ts";
import type { Focus, State } from "./model.ts";
import { Board, Message } from "./view.ts";

export function setup(
  _send: (message: typeof Message.Type) => void,
  restored: State | undefined,
  window: AppWindow,
) {
  const registry = AtomRegistry.make();

  // Fill the desktop work area on launch, not on every hot reload.
  if (!restored) Effect.runFork(Desktop.maximize);

  // Hot reload keeps an open draft. Put the keyboard back in its title once
  // the registry is hydrated and the first render is up.
  if (restored)
    setTimeout(() => {
      const { draft, deleting } = registry.get(session);
      if (draft && deleting === null) window.focus("title");
    }, 0);

  return {
    registry,
    onEmit(target: typeof Focus.Type) {
      window.focus(target._tag === "Title" ? "title" : "workspace");
    },
    onDispose() {
      registry.dispose();
    },
  };
}

export default app({
  name: "Orbit",
  main: import.meta.url,
  component: Board,
  props: {},
  setup,
  id: "local.effect-gpui.board",
  version: "0.1.0",
});
