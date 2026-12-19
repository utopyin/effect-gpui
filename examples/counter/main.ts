import { Schema } from "effect";
import { Atom } from "effect/reactivity";
import { UiAtom, UiSchema } from "effect/ui";
import { Gpui } from "effect-gpui";
import { app } from "effect-gpui/app";

const count = Atom.make(0).pipe(Atom.serializable({ key: "Count", schema: Schema.Finite }));
const Count = UiAtom.share(count, { name: "Count", schema: Schema.Finite });
const Message = UiSchema.TaggedEnum({ Add: { amount: Schema.Finite }, Reset: {} });

const Counter = Gpui.component({
  name: "Counter",
  model: Schema.Null,
  message: Message,
  reads: { count: Count },
}).make({
  init: () => null,
  update: ($, message) =>
    $.run(Count.set(message._tag === "Reset" ? 0 : $.reads.count + message.amount)),
  view: (h) => {
    const button = h.button.style({
      bg: "#383E53",
      rounded: 8,
      px: 18,
      py: 10,
      items_center: true,
    });

    return h.column.style({ size_full: true, bg: "#171924" }).children(
      h.div.dragRegion().style({ h: 38, flex_none: true }),
      h.column
        .style({
          flex_1: true,
          pb: 38,
          items_center: true,
          justify_center: true,
          gap: 20,
          bg: "#171924",
          text_color: "#F5F6FA",
        })
        .children(
          h.div.style({ text_sm: true, text_color: "#ABB2CE" }).children("Effect Atom"),
          h.div.style({ text_size: 52, font_bold: true }).children(String(h.reads.count)),
          h.row.style({ gap: 8 }).children(
            button
              .attr("accessibility_label", "Decrease")
              .on("click", Message.Add({ amount: -1 }))
              .children("−1"),
            button
              .attr("accessibility_label", "Reset")
              .on("click", Message.Reset())
              .children("Reset"),
            button
              .style({ bg: "#6355D8" })
              .attr("accessibility_label", "Increase")
              .on("click", Message.Add({ amount: 1 }))
              .children("+1"),
          ),
        ),
    );
  },
});

export default app({ name: "Counter", main: import.meta.url, component: Counter, props: {} });
