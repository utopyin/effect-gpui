import type { Atom } from "effect/reactivity";
import type { Gpui } from "effect-gpui";
import type { listTasks } from "./atoms.ts";
import { IssueEditor } from "./editor.ts";
import { Kanban, preview, type Gesture } from "./kanban.ts";
import { workspaceKeys } from "./keyboard.ts";
import { Message, type State, type Write, isView, views } from "./model.ts";
import { Sidebar, sidebarWidth, viewIcons } from "./sidebar.ts";
import {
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

function help(h: H) {
  return backdrop(h).children(
    dialog(h, 370).children(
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
    ),
  );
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
  {
    failure,
    editing,
    pending,
    favorite,
    drag,
  }: {
    failure: Write | undefined;
    editing: boolean;
    pending: boolean;
    favorite: boolean;
    drag: Gesture | null;
  },
) {
  const locked = editing || model.help;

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
      h.lazy(toolbar, model, locked, tasks.waiting, pending, favorite),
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

  let workspace = h.column
    .id("workspace")
    .tabStop(false)
    .focused(true)
    .keys(workspaceKeys(editing))
    .on("key_down", (event) => Message.Key({ key: event.keystroke }))
    .on("mouse_up", Message.CancelDrag());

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
      model.help && help(h),
      IssueEditor(h, { onEmit: (event) => event }),
    );
}
