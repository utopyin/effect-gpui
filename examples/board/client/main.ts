import { AtomRegistry } from "effect/reactivity";
import { app, type AppContext } from "effect-gpui/shell";
import { Input, InputState, v_flex } from "gpui-base";
import { Background, div, svg } from "gpui-kit";
import { session, Input as EditorInput, EditorMessage } from "./editor.ts";
import { icons } from "./icons.ts";
import type { Focus, State } from "./model.ts";
import { Board, Message } from "./view.ts";

export function setup(
  send: (message: typeof Message.Type) => void,
  cx: AppContext,
  restored?: State,
) {
  // Zoom once after mount so the board fills the desktop work area.
  if (!restored)
    cx.timer.after(0, () => {
      if (!window.is_maximized() && !window.is_fullscreen()) window.zoom_window();
    });

  const focus = cx.focus_handle();
  // InputState has no public focus method. A non-tabbable parent gives us
  // a stable starting point immediately before the input in GPUI's tab order.
  const anchor = cx.focus_handle();

  const focusTitle = () => {
    anchor.focus();
    window.focus_next();
  };

  focus.focus();
  const title = InputState.new({ placeholder: "Issue title" });
  const registry = AtomRegistry.make();

  title.on("change", () =>
    registry.set(EditorInput.atom, EditorMessage.Draft({ title: title.value() })),
  );
  title.on("submit", () => registry.set(EditorInput.atom, EditorMessage.Submit()));
  let editing = false;

  // Hydration runs after setup and before the first frame.
  if (restored)
    cx.timer.after(0, () => {
      const { draft, deleting } = registry.get(session);

      if (!draft || deleting !== null) return;

      editing = true;
      title.set_value(draft.title);
      focusTitle();
    });

  // Tab past the last control returns to board navigation.
  title.on("focus", () => {
    if (!editing) focus.focus();
  });
  title.on("blur", () => {
    // A click on empty dialog space lands on the workspace.
    if (editing && focus.is_focused()) focusTitle();
  });

  return {
    registry,
    elements: {
      ...Object.fromEntries(
        Object.keys(icons).map((name) => [name, () => svg(`icons/${name}.svg`)]),
      ),
      // The rail divider fades in from the top of the window.
      fade: (id: string) => {
        const line = div();
        line.id(id);
        line.bg(
          Background.linear_gradient(
            180,
            Background.stop("#FFFFFF00", 0),
            Background.stop("#FFFFFF0D", 0.12),
          ),
        );

        return line;
      },
      column: (id: string) => {
        const column = v_flex();
        column.id(id);

        if (id === "title-target") column.track_focus(anchor).tab_stop(false);

        if (id === "workspace") {
          column
            .track_focus(focus)
            .tab_stop(false)
            .on_key_down((event) => {
              if (event.key === "f11") {
                if (!event.is_held) window.toggle_fullscreen();
                return;
              }

              // Leave text, composition and editing shortcuts with the native input.
              if (editing && event.key !== "escape") return;

              const navigating = ["up", "down", "left", "right", "j", "k"].includes(
                event.keystroke,
              );

              if (event.is_held && !navigating) return;
              // Tab-focused buttons own Enter. Arrow navigation puts subsequent
              // Enter presses back on the board selection.
              if (event.key === "enter" && !focus.is_focused()) return;
              if (navigating) focus.focus();

              send(Message.Key({ key: event.keystroke }));
            });
        }

        return column;
      },
      title: () => Input.new(title),
    },
    onEmit(target: typeof Focus.Type) {
      editing = target._tag === "Title";

      if (target._tag === "Workspace") return focus.focus();
      // Picker changes only move focus. Replacing the value would also
      // overwrite the native selection and any in-flight edits.
      if (target.value !== undefined) title.set_value(target.value);

      focusTitle();
    },
    onDispose() {
      editing = false;
      anchor.release();
      focus.release();
      title.release();
      registry.dispose();
    },
  };
}

export default app(Board, {}, setup);
