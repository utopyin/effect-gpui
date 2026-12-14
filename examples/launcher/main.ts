import { Schema } from "effect";
import { Gpui } from "effect-gpui";
import * as Desktop from "effect-gpui/desktop";
import { app } from "effect-gpui/shell";

const Shortcut = "ctrl+alt+cmd+KeyK";

const Launcher = Gpui.component({
  name: "Launcher",
  model: Schema.Struct({ opened: Schema.Finite }),
  message: Schema.Literals(["Toggle", "Close"]),
  reads: {
    visible: Desktop.Visible,
    toggle: { provider: Desktop.hotkey(Shortcut), onChange: () => "Toggle" as const },
  },
}).make({
  init: () => ({ opened: 0 }),
  update: ($, message) => {
    switch (message) {
      case "Toggle":
        return $.evolve({ opened: $.model.opened + ($.reads.visible ? 0 : 1) }).run(
          Desktop.Visible.set(!$.reads.visible),
        );
      case "Close":
        return $.run(Desktop.Visible.set(false));
    }
  },
  view: (h, model) =>
    h.column
      .style({ size_full: true, p: 24, gap: 12, bg: "#1C1C22", text_color: "#ECECF1" })
      .children(
        h.div.style({ text_xl: true, font_semibold: true }).children("Launcher"),
        h.div.children(`Press ${Shortcut} anywhere to toggle this panel.`),
        h.div.children(`Opened ${model.opened} times.`),
        h.button
          .style({ px: 14, py: 8, rounded: 8, bg: "#6355D8", text_color: "#FFFFFF" })
          .on("click", "Close")
          .children("Hide"),
      ),
});

export default app(Launcher, {});
