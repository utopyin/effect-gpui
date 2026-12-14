import type { Atom } from "effect/reactivity";
import type { Gpui } from "effect-gpui";
import { labels, priorities, stages } from "../rpc.ts";
import { Kanban, preview, type Gesture } from "./kanban.ts";
import type { listTasks } from "./atoms.ts";
import { Message, type State, type Write, isView, valid, views } from "./model.ts";
import { Sidebar, sidebarWidth, viewIcons } from "./sidebar.ts";
import {
  panel,
  dialogEdge,
  priority,
  primary,
  stageName,
  status,
  backdrop,
  cap,
  chrome,
  code,
  control,
  dialog,
  dim,
  divider,
  edge,
  faint,
  family,
  gold,
  hairline,
  icon,
  ink,
  label,
  surface,
  tool,
  type,
  violet,
} from "./ui.ts";

type H = Gpui.H<typeof Message.Type>;

function editor(
  h: H,
  form: NonNullable<State["editor"]>,
  picker: State["picker"],
  failed: boolean,
) {
  const creating = form.id === null;
  const save = creating ? "Create issue" : "Save changes";

  const option = (active: boolean) =>
    ({
      bg: active ? "#37373D" : panel,
      border: hairline,
      border_color: active ? "#404046" : dialogEdge,
    }) as const;

  return dialog(h, 610).children(
    h.row
      .style({ px: 18, pt: 14, gap: 7, items_center: true, text_color: dim, ...type.title })
      .children(
        icon(h, "engineering", gold),
        "Engineering",
        icon(h, "chevron", faint, 12),
        h.div.style({ text_color: ink }).children(form.id === null ? "New issue" : code(form.id)),
        h.div.style({ flex_1: true }),
        control(h, "Close", Message.Cancel()).style({ px: 4 }).children(icon(h, "close")),
      ),
    h.column.style({ px: 18, py: 14, gap: 13 }).children(
      h.column.id("title-target").children(
        h.el("title").attr("accessibility_label", "Issue title").prop("style", {
          font_family: family,
          text_size: 17,
          font_weight: 500,
          text_color: ink,
          w_full: true,
          h: 34,
          py: 5,
          bg: panel,
        }),
      ),
      form.title.trim().length > 120 &&
        h.div.style({ text_color: "#FF9898" }).children("Use at most 120 characters."),
      h.row.style({ gap: 6, items_center: true, flex_wrap: true }).children(
        stages.map((stage) =>
          control(h, stage, Message.Stage({ stage }))
            .style(option(form.stage === stage))
            .children(icon(h, stage, status[stage], 14), stageName[stage]),
        ),
        control(h, "Change priority", Message.Pick({ field: "priority" }))
          .style(option(picker === "priority"))
          .children(priority(h, form.priority), form.priority, icon(h, "down", dim, 12)),
        control(h, "Change label", Message.Pick({ field: "label" }))
          .style(option(picker === "label"))
          .children(label(h, form.label), icon(h, "down", dim, 12)),
      ),
      picker &&
        h.row
          .style({
            gap: 6,
            pt: 11,
            border_t: hairline,
            border_color: edge,
            items_center: true,
            flex_wrap: true,
          })
          .children(
            picker === "priority"
              ? priorities.map((value) =>
                  control(h, value, Message.Priority({ priority: value }))
                    .style(option(form.priority === value))
                    .children(priority(h, value), value),
                )
              : labels.map((value) =>
                  control(h, value, Message.Label({ label: value }))
                    .style(option(form.label === value))
                    .children(label(h, value)),
                ),
          ),
      failed &&
        h.div.style({ text_color: "#F08B88" }).children("Could not save your changes. Try again."),
    ),
    h.row
      .style({ px: 18, py: 12, gap: 8, items_center: true, border_t: hairline, border_color: edge })
      .children(
        !creating && control(h, "Delete", Message.Delete()).children(icon(h, "trash"), "Delete"),
        h.div.style({ flex_1: true }),
        control(h, "Cancel", Message.Cancel()).children("Cancel"),
        primary(h, save, Message.Submit(), !valid(form.title)).children(save),
      ),
  );
}

const shortcuts = [
  ["Tab / ⇧ Tab", "Move focus"],
  ["C", "New issue"],
  ["↑ ↓ ← →", "Navigate"],
  ["Enter", "Edit or save"],
  ["1 2 3", "Move to column"],
  ["F11", "Toggle full screen"],
  ["[", "Toggle sidebar"],
  ["P", "Sort by priority"],
  ["V", "Switch view"],
  ["R", "Refresh"],
  ["Delete", "Delete issue"],
  ["Esc", "Cancel or close"],
] as const;

function overlay(h: H, model: State) {
  if (!model.help && !model.deleting && !model.editor) return undefined;

  const content = model.help
    ? dialog(h, 370).children(
        h.row
          .style({ px: 18, pt: 14, items_center: true, justify_between: true, ...type.heading })
          .children(
            "Keyboard shortcuts",
            control(h, "Close", Message.Help()).children(icon(h, "close")),
          ),
        h.column
          .style({ px: 18, py: 14, gap: 10 })
          .children(
            shortcuts.map(([key, action]) =>
              h.row
                .style({ items_center: true, justify_between: true })
                .children(action, cap(h, key)),
            ),
          ),
      )
    : model.deleting
      ? dialog(h, 380).children(
          h.column
            .style({ p: 18, gap: 10 })
            .children(
              h.div
                .style({ ...type.heading, text_size: 15 })
                .children(`Delete ${code(model.selected!)}?`),
              h.div.style({ text_color: dim }).children("This action cannot be undone."),
              h.row
                .style({ gap: 8, pt: 8 })
                .children(
                  h.div.style({ flex_1: true }),
                  control(h, "Keep", Message.Cancel()).children("Keep"),
                  control(h, "Delete issue", Message.Delete())
                    .style({ bg: "#AE3B46", text_color: ink })
                    .children("Delete issue"),
                ),
            ),
        )
      : editor(h, model.editor!, model.picker, model.saveError);

  return backdrop(h).children(content);
}

function titlebar(h: H, sidebar: boolean, locked: boolean) {
  return h.row
    .dragRegion()
    .style({ flex_none: true, h: 44, items_center: true })
    .children(
      h.row
        // Clear the macOS traffic lights. With the sidebar open, align the toggle
        // with the compose button at the right edge of the sidebar header.
        .style(
          sidebar
            ? { ...sidebarWidth, pl: 96, pr: 12, items_center: true }
            : { w: 128, pl: 96, items_center: true },
        )
        .children(
          sidebar && h.div.style({ flex_1: true }),
          tool(h, "Toggle sidebar", "sidebar", Message.Sidebar(), locked),
        ),
      h.row
        .style({
          w: "20%",
          min_w: 135,
          max_w: 240,
          h: 29,
          px: 12,
          gap: 7,
          rounded: 9,
          bg: "#242426",
          items_center: true,
          ...type.caption,
        })
        .children(icon(h, "orbit", violet), "Orbit"),
      tool(h, "New issue", "plus", Message.New({ stage: "Backlog" }), locked).style({ mx: 5 }),
    );
}

function toolbar(
  h: H,
  { filter, list, byPriority }: State,
  locked: boolean,
  waiting: boolean,
  pending: boolean,
  favorite: boolean,
) {
  const round = { bg: "#1E1E20", border: hairline, border_color: edge } as const;

  return h.column.style({ flex_none: true }).children(
    h.row
      .style({
        h: 48,
        pl: 19,
        pr: 10,
        items_center: true,
        gap: 8,
        border_b: hairline,
        border_color: divider,
      })
      .children(
        icon(h, "engineering", gold),
        icon(h, "chevron", faint, 12),
        icon(h, "orbit", violet, 17),
        h.div.style(type.title).children("Orbit"),
        tool(
          h,
          favorite ? "Remove from favorites" : "Add to favorites",
          favorite ? "star" : "unstar",
          Message.Favorite(),
          locked,
          favorite ? "#FFC800" : dim,
        ),
        h.div.style({ flex_1: true }),
        pending && h.div.style({ ...type.caption, text_color: faint }).children("Saving…"),
        tool(h, "Refresh", "refresh", Message.Reload(), locked || waiting || !!pending),
        tool(h, "Keyboard shortcuts", "keyboard", Message.Help(), locked),
      ),
    h.row.style({ h: 48, px: 9, items_center: true, gap: 5, overflow_x_scroll: true }).children(
      views.map((view) => {
        const active = filter === view;

        return control(h, `Filter by ${view}`, Message.Filter({ filter: view }), locked)
          .style({
            ...round,
            flex_none: true,
            px: 11,
            h: 30,
            rounded: 15,
            text_color: active ? ink : dim,
            bg: active ? "#2A2A2D" : round.bg,
          })
          .children(active && icon(h, viewIcons[view], "#C8C8CE", 15), view);
      }),
      !isView(filter) &&
        control(h, "Clear label", Message.Filter({ filter: "All issues" }), locked)
          .style({ ...round, h: 30, rounded: 15 })
          .children(label(h, filter), icon(h, "close", dim, 12)),
      h.div.style({ flex_1: true }),
      tool(h, "Sort by priority", "sort", Message.Sort(), locked, byPriority ? violet : dim).style({
        ...round,
        bg: byPriority ? "#2B293F" : round.bg,
      }),
      tool(
        h,
        list ? "Show board" : "Show list",
        list ? "board" : "list",
        Message.Layout({ list: !list }),
        locked,
      ).style(round),
      tool(h, "New issue", "compose", Message.New({ stage: "Backlog" }), locked, "#DADADF").style(
        round,
      ),
    ),
  );
}

function failureText({ payload, interrupted }: Write) {
  if (interrupted) return "Save interrupted by reload. Check the latest issues before retrying.";

  switch (payload._tag) {
    case "Move":
      return `Could not move ${code(payload.id)}.`;
    case "Delete":
      return `Could not delete ${code(payload.id)}.`;
    default:
      return "Could not save your changes.";
  }
}

export function renderBoard(
  h: H,
  model: State,
  tasks: Atom.Type<typeof listTasks>,
  favorite: boolean,
  drag: Gesture | null,
) {
  const failure = model.failures[0];
  const locked = !!model.editor || model.deleting || model.help;

  const dragged =
    drag?.position && tasks._tag === "Success"
      ? tasks.value.find((row) => row.id === drag.id)
      : undefined;

  const pane = h.column
    .style({
      flex_1: true,
      min_w: 0,
      bg: surface,
      border: hairline,
      border_color: divider,
      rounded: 14,
      overflow_hidden: true,
    })
    .children(
      h.lazy(toolbar, model, locked, tasks.waiting, !!model.pending, favorite),
      failure &&
        !locked &&
        h.row
          .style({ px: 16, gap: 8, items_center: true, ...type.caption })
          .children(
            h.div.style({ text_color: "#F08B88" }).children(failureText(failure)),
            failure.draft && control(h, "Review draft", Message.Review()).children("Review draft"),
            control(h, "Dismiss", Message.Dismiss()).children(icon(h, "close")),
          ),
      tasks._tag === "Success"
        ? Kanban(h, {
            props: {
              rows: tasks.value,
              list: model.list,
              selected: model.selected,
              locked,
              filter: model.filter,
              byPriority: model.byPriority,
            },
            onEmit: (event) => event,
          })
        : h.div
            .style({ flex_1: true, p: 22, text_color: dim })
            .children(
              tasks._tag === "Failure"
                ? "Could not load issues. Check the local server and press R to refresh."
                : "Loading issues…",
            ),
    );

  let workspace = h.column.id("workspace").on("mouse_up", Message.CancelDrag());

  if (drag) {
    workspace = workspace
      .on("mouse_move", ({ position }) => Message.Outside({ position }))
      .on("hover", (inside) => (inside ? undefined : Message.CancelDrag()));
  }

  return workspace
    .style({ size_full: true, bg: chrome, text_color: ink, ...type.body, font_family: family })
    .children(
      h.lazy(titlebar, model.sidebar, locked),
      h.row
        .style({
          flex_1: true,
          min_h: 0,
          items_stretch: true,
          pl: model.sidebar ? 0 : 8,
          pr: 8,
          pb: 8,
        })
        .children(
          model.sidebar &&
            Sidebar(h, {
              props: { filter: model.filter, list: model.list, locked },
              onEmit: (event) => event,
            }),
          pane,
        ),
      dragged && drag && preview(h, drag, dragged),
      overlay(h, model),
      // GPUI moves focus using the previous frame. Keep the retained input
      // last while closed so the opening shortcut can focus it immediately.
      (!model.editor || model.deleting) &&
        h.column
          .id("title-target")
          .style({ absolute: true, size: 1, opacity: 0, overflow_hidden: true })
          .children(h.el("title")),
    );
}
