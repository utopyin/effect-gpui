import { Schema } from "effect";
import { Atom } from "effect/reactivity";
import { UiAtom, UiSchema } from "effect/ui";
import { Gpui } from "effect-gpui";
import { labels } from "../rpc.ts";
import { Filter, isView, navigation, views } from "./model.ts";
import {
  chrome,
  control,
  dim,
  dots,
  faint,
  gold,
  hairline,
  icon,
  ink,
  tool,
  type,
  violet,
} from "./ui.ts";

export const Favorite = UiAtom.share(
  Atom.make(true).pipe(Atom.serializable({ key: "Orbit.Favorite", schema: Schema.Boolean })),
  { name: "Favorite" },
);
const Message = UiSchema.TaggedEnum(navigation);

type H = Gpui.H<typeof Message.Type>;

export const Sidebar = Gpui.component({
  name: "Sidebar",
  model: Schema.Null,
  props: Schema.Struct({ filter: Filter, list: Schema.Boolean, locked: Schema.Boolean }),
  reads: { favorite: Favorite },
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => render(h, h.props.filter, h.props.list, h.reads.favorite, h.props.locked),
});
export const viewIcons = { "All issues": "layers", Open: "open", Completed: "closed" } as const;
export const sidebarWidth = { w: "22%", min_w: 211, max_w: 268, flex_none: true } as const;

function render(h: H, filter: Filter, list: boolean, favorite: boolean, locked: boolean) {
  const all = Message.Filter({ filter: "All issues" });

  const item = (
    name: string,
    action: typeof Message.Type,
    glyph:
      | ReturnType<typeof icon<typeof Message.Type>>
      | Gpui.Element<typeof Message.Type, never, "div">,
    active = false,
  ) =>
    control(h, action._tag === "Filter" ? `Filter by ${name}` : name, action, locked)
      .style({
        w_full: true,
        px: 9,
        h: 31,
        gap: 8,
        bg: active ? "#1D1D20" : chrome,
        ...type.body,
        text_color: active ? ink : dim,
      })
      .children(glyph, name, h.div.style({ flex_1: true }));

  const section = (name: string) =>
    h.div
      .style({
        ...type.caption,
        text_color: faint,
        px: 9,
        pt: 24,
        pb: 7,
      })
      .children(name);

  return h.row.style({ ...sidebarWidth, items_stretch: true }).children(
    h.column.style({ w: 50, flex_none: true, items_center: true, gap: 7, pb: 6 }).children(
      h.row.style({ h: 47, items_center: true }).children(
        h.row
          .style({
            size: 28,
            rounded: 8,
            bg: "#5E57D6",
            items_center: true,
            justify_center: true,
          })
          .children(icon(h, "workspace", "#FFFFFF", 16)),
      ),
      views.map((view) => {
        const active = filter === view || (view === "All issues" && !isView(filter));

        return tool(
          h,
          view,
          view === "All issues" ? "home" : viewIcons[view],
          Message.Filter({ filter: view }),
          locked,
          active ? ink : dim,
        ).style({ bg: active ? "#242426" : chrome, size: 35, h: 35, rounded: 9 });
      }),
      h.div.style({ flex_1: true }),
      tool(h, "Keyboard shortcuts", "keyboard", Message.Help(), locked),
    ),
    // The rail divider fades in from the top of the window.
    h.div.style({
      w: hairline,
      flex_none: true,
      bg: {
        angle: 180,
        stops: [
          ["#FFFFFF00", 0],
          ["#FFFFFF0D", 0.12],
        ],
      },
    }),
    h.column.style({ flex_1: true, min_w: 0, px: 10, pb: 10 }).children(
      h.row
        .style({
          h: 47,
          flex_none: true,
          pl: 9,
          pr: 2,
          items_center: true,
          justify_between: true,
          ...type.title,
        })
        .children(
          "Home",
          tool(h, "New issue", "compose", Message.New({ stage: "Backlog" }), locked, ink).style({
            bg: "#1E1E20",
          }),
        ),
      h.column.style({ flex_1: true, min_h: 0, gap: 1, pt: 9, overflow_y_scroll: true }).children(
        item("Board", Message.Layout({ list: false }), icon(h, "board", !list ? ink : dim), !list),
        item("List", Message.Layout({ list: true }), icon(h, "list", list ? ink : dim), list),
        favorite && section("Favorites"),
        favorite && item("Orbit", all, icon(h, "orbit", violet)),
        section("Labels"),
        labels.map((name) =>
          item(
            name,
            Message.Filter({ filter: name }),
            h.div.style({ size: 8, flex_none: true, mx: 4, rounded: 4, bg: dots[name] }),
            name === filter,
          ),
        ),
        section("Your teams"),
        item("Engineering", all, icon(h, "engineering", gold)),
      ),
    ),
  );
}
