import { Effect, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Gpui } from "effect-gpui";
import * as Desktop from "effect-gpui/desktop";
import { app } from "effect-gpui/app";
import {
  changes,
  applicationIcons,
  nameOf,
  results,
  makeScanApplications,
} from "./applications.ts";

const Paths = Schema.Array(Schema.String);
const Icons = Schema.Record(Schema.String, Schema.String);

const Message = UiSchema.TaggedEnum({
  Toggle: {},
  Visibility: { visible: Schema.Boolean },
  Search: { query: Schema.String },
  Key: { key: Schema.String },
  Open: { path: Schema.String },
  Finished: { path: Schema.String, ok: Schema.Boolean },
  Scanned: { paths: Paths },
  Icons: { icons: Icons },
});

class OpenApplication extends Command.Service<OpenApplication>()("OpenApplication", {
  args: { path: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      return ({ path }) =>
        spawner.exitCode(ChildProcess.make("/usr/bin/open", [path])).pipe(
          Effect.match({
            onSuccess: (code) => Message.Finished({ path, ok: code === 0 }),
            onFailure: () => Message.Finished({ path, ok: false }),
          }),
        );
    }),
  );
}

const Model = Schema.Struct({
  paths: Paths,
  recent: Paths,
  icons: Icons,
  query: Schema.String,
  selected: Schema.Finite,
  start: Schema.Finite,
  error: Schema.String,
  opening: Schema.Boolean,
});

const rows = 9;
const reset = { query: "", selected: 0, start: 0, error: "" };
const palette = ["#8451CC", "#2775C7", "#B85353", "#268673", "#BC7330"] as const;

function selection(start: number, selected: number, count: number) {
  const lastStart = Math.max(0, count - rows);

  return {
    selected,
    start: Math.min(lastStart, selected, Math.max(start, selected - rows + 1)),
  };
}

const glass = {
  bg: {
    angle: 165,
    stops: [
      ["#282829FA", 0],
      ["#202021F5", 1],
    ],
  },
  border: 1,
  border_color: "#FFFFFF1C",
  rounded: 18,
} as const;

const Launcher = Gpui.component({
  name: "Launcher",
  props: Schema.Struct({ paths: Paths }),
  model: Model,
  restore: false,
  message: Message,
  reads: {
    visible: { provider: Desktop.Visible, onChange: (visible) => Message.Visibility({ visible }) },
    toggle: { provider: Desktop.hotkey("Alt+Space"), onChange: () => Message.Toggle() },
  },
}).make({
  init: ($) => ({
    ...reset,
    paths: $.props.paths,
    recent: [],
    icons: {},
    opening: false,
  }),
  subscriptions: ({ model }) => [
    Subscription.make(
      "Applications",
      changes.pipe(Stream.map((paths) => Message.Scanned({ paths }))),
    ),
    Subscription.make("Icons", model.paths, (paths) =>
      applicationIcons(paths).pipe(Stream.map((icons) => Message.Icons({ icons }))),
    ),
  ],
  update: ($, message) => {
    const model = $.model;

    const open = (path: string | undefined) =>
      !path || model.opening || !model.paths.includes(path)
        ? model
        : $.evolve({ opening: true, error: "" })
            .run(Desktop.Visible.set(false))
            .run(OpenApplication.make({ path }));

    switch (message._tag) {
      case "Toggle":
        return $.evolve(reset).run(Desktop.Visible.set(!$.reads.visible));
      case "Visibility":
        return message.visible ? model : $.evolve(reset);
      case "Search":
        return $.evolve({ ...reset, query: message.query });
      case "Key": {
        if (message.key === "escape") return $.evolve(reset).run(Desktop.Visible.set(false));

        const matches = results(model.paths, model.query, model.recent);

        if (message.key === "enter") return open(matches[model.selected]);
        if (!matches.length) return model;

        const delta = message.key === "up" ? -1 : 1;

        return $.evolve({
          ...selection(
            model.start,
            (model.selected + delta + matches.length) % matches.length,
            matches.length,
          ),
          error: "",
        });
      }
      case "Open":
        return open(message.path);
      case "Finished":
        if (!message.ok)
          return $.evolve({ opening: false, error: "Could not open " + nameOf(message.path) }).run(
            Desktop.Visible.set(true),
          );

        return $.evolve({
          opening: false,
          recent: [message.path, ...model.recent.filter((path) => path !== message.path)].slice(
            0,
            8,
          ),
        });
      case "Scanned": {
        const previous = results(model.paths, model.query, model.recent)[model.selected];
        const matches = results(message.paths, model.query, model.recent);
        const selected = previous ? Math.max(0, matches.indexOf(previous)) : 0;

        const icons = Object.fromEntries(
          Object.entries(model.icons).filter(([path]) => message.paths.includes(path)),
        );

        return $.evolve({
          paths: message.paths,
          ...selection(model.start, selected, matches.length),
          icons,
        });
      }
      case "Icons":
        return $.evolve({ icons: { ...model.icons, ...message.icons } });
    }
  },
  view: (h, model) => {
    const matches = results(model.paths, model.query, model.recent);
    // One extra result continues behind the floating actions.
    const visible = matches.slice(model.start, model.start + rows + 1);
    const muted = "#FFFFFF9C";

    const key = (text: string) =>
      h.div
        .style({
          bg: "#FFFFFF04",
          border: 1,
          border_color: "#FFFFFF32",
          rounded: 6,
          px: 4,
          py: 1,
          text_size: 11,
          text_color: muted,
        })
        .children(text);

    const hover = { bg: "#FFFFFF21", text_color: "#FFFFFF" } as const;
    const pressed = { bg: "#FFFFFF30" } as const;

    const move = (direction: string, symbol: string) =>
      key(symbol)
        .label("Move " + direction)
        .style({ cursor: "pointer" })
        .hover(hover)
        .active(pressed)
        .on("click", Message.Key({ key: direction }));

    const selected = matches[model.selected];

    return h.column
      .style({
        size_full: true,
        relative: true,
        bg: {
          angle: 165,
          stops: [
            ["#151515D9", 0],
            ["#101011DF", 1],
          ],
        },
        // The native macOS panel clips the glass and draws its own rim.
        p: 1,
        overflow_hidden: true,
        text_color: "#FAFAFA",
        text_size: 14,
      })
      .keys({ keys: ["up", "down", "escape"], held: ["up", "down"] })
      .on("key_down", (event) => Message.Key({ key: event.key }))
      .children(
        h.row
          .style({
            h: 64,
            px: 16,
            gap: 12,
            flex_none: true,
          })
          .children(
            h.svg.path("mark.svg").style({ size: 22, text_color: "#FFFFFF69" }),
            h.input
              .id("search")
              .label("Search applications")
              .focused(h.reads.visible)
              .value(model.query)
              .placeholder("Search applications…")
              .caretColor("#FAFAFA")
              .on("change", (query) => Message.Search({ query }))
              .on("submit", Message.Key({ key: "enter" }))
              .style({ flex_1: true, h: 34, text_size: 20, text_color: "#FAFAFC" }),
            h.row
              .label("Dismiss launcher")
              .tooltip("Dismiss (Esc)")
              .style({
                size: 30,
                justify_center: true,
                rounded: 9,
                cursor: "pointer",
                text_color: muted,
              })
              .hover(hover)
              .active(pressed)
              .on("click", Message.Key({ key: "escape" }))
              .children(h.svg.path("shapes.svg").style({ size: 18 })),
          ),
        h.column.style({ flex_1: true, px: 7 }).children(
          h.row
            .style({
              h: 23,
              flex_none: true,
              px: 8,
              justify_between: true,
              text_color: muted,
              text_size: 11,
              font_semibold: true,
            })
            .children(h.div.children(model.query.trim() ? "Results" : "Applications")),
          ...visible.map((path, i) => {
            const active = i + model.start === model.selected;
            const name = nameOf(path);
            const icon = model.icons[path];

            const row = h.row.key(path);

            const result =
              i === rows
                ? row.style({ opacity: model.error ? 0 : 0.7 })
                : row
                    .label("Open " + name)
                    .style({ cursor: "pointer" })
                    .hover({ bg: active ? "#FFFFFF1F" : "#FFFFFF0B" })
                    .on("click", Message.Open({ path }));

            return result
              .style({
                h: 38,
                flex_none: true,
                px: 8,
                gap: 10,
                rounded: 10,
                bg: active ? "#FFFFFF17" : "#00000000",
              })
              .children(
                icon
                  ? h.img.src(icon).style({ size: 26, flex_none: true })
                  : h.row
                      .style({
                        size: 22,
                        mx: 2,
                        rounded: 7,
                        justify_center: true,
                        font_semibold: true,
                        bg: palette[name.charCodeAt(0) % palette.length],
                      })
                      .children(name.slice(0, 1).toUpperCase()),
                h.div
                  .style({ flex_1: true, truncate: true, font_medium: true, text_size: 14 })
                  .children(name),
                h.div
                  .style({ text_color: muted, text_size: 13 })
                  .children(model.recent.includes(path) ? "Recent" : "Application"),
              );
          }),
          !selected
            ? h.column
                .style({ flex_1: true, items_center: true, justify_center: true, gap: 10, pb: 36 })
                .children(
                  h.svg.path("search.svg").style({ size: 32, text_color: muted }),
                  h.div
                    .style({ font_medium: true, text_size: 16 })
                    .children(
                      model.paths.length ? "No matching applications" : "No applications found",
                    ),
                  h.div
                    .style({ text_color: muted })
                    .children(
                      model.paths.length
                        ? "Try a different name."
                        : "Check your Applications folders.",
                    ),
                )
            : null,
        ),
        visible.length > rows
          ? h.div.style({
              absolute: true,
              bottom: 0,
              left: 0,
              right: 0,
              h: 64,
              bg: {
                angle: 180,
                stops: [
                  ["#10101100", 0],
                  ["#101011F5", 0.94],
                ],
              },
            })
          : null,
        h.row.style({ absolute: true, bottom: 8, right: 8, left: 16, h: 36, gap: 12 }).children(
          h.div
            .style({
              flex_1: true,
              text_size: 12,
              text_color: model.error ? "#FFA3A3" : muted,
              truncate: true,
            })
            .children(model.error),
          selected
            ? h.row
                .style({ ...glass, h: 36, pl: 2, pr: 13, gap: 4, text_size: 13, font_medium: true })
                .children(
                  h.row
                    .label("Open application")
                    .style({ gap: 8, h: 30, px: 10, rounded: 15, cursor: "pointer" })
                    .hover(hover)
                    .active(pressed)
                    .on("click", Message.Open({ path: selected }))
                    .children(model.opening ? "Opening…" : "Open Application", key("↵")),
                  h.row
                    .style({ gap: 4, text_color: muted })
                    .children(
                      h.div.style({ mr: 4 }).children("Navigate"),
                      move("up", "↑"),
                      move("down", "↓"),
                    ),
                )
            : null,
        ),
      );
  },
});

export default app({
  name: "Launcher",
  main: import.meta.url,
  component: Component.provide(Launcher, OpenApplication.layer),
  props: Effect.gen(function* () {
    const scan = yield* makeScanApplications;
    const paths = yield* scan;
    return { paths };
  }),
  id: "local.effect-gpui.launcher",
  version: "0.1.0",
  desktop: {
    activation: "accessory",
    window: {
      kind: "panel",
      width: 750,
      height: 476,
      cornerRadius: 26,
      background: "blurred",
      visible: false,
      hideOnBlur: true,
    },
  },
});
