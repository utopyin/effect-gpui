import { Schema } from "effect";
import { Gpui } from "effect-gpui";

export const Message = Gpui.component({
  name: "Message",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.set(null),
  view: (h) => h.div.children(h.props.text),
});
