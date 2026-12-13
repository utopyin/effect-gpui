import type { Atom } from "effect/reactivity";
import type { Gpui } from "effect-gpui";
import { labels, priorities, stages, type Task } from "../rpc.ts";
import type { listTasks } from "./atoms.ts";
import type { Icon } from "./icons.ts";
import {
  Message,
  type State,
  type Filter,
  type Target,
  type Write,
  isView,
  valid,
  views,
  visibleIssues,
} from "./model.ts";

type H = Gpui.H<typeof Message.Type>;
type Color = `#${string}`;
const chrome = "#0B0B0D";
const surface = "#131315";
const panel = "#1B1B1D";
const hairline = 0.5;
const divider = "#FFFFFF06";
const edge = "#FFFFFF0A";
const dialogEdge = "#FFFFFF12";
const ink = "#F2F2F4";
const dim = "#A2A2A7";
const faint = "#909096";
const violet = "#A6ACFB";
const gold = "#E8B800";
const status = { Backlog: "#B5B5BB", Active: "#FFCD00", Done: "#6974E9" } as const;

const dots = {
  Feature: "#AB91EE",
  Improvement: "#67A5E8",
  Design: "#EB92BE",
  Bug: "#E76C67",
} as const;

const family =
  globalThis.process?.platform === "linux"
    ? "Inter"
    : globalThis.process?.platform === "win32"
      ? "Segoe UI"
      : ".SystemUIFont";

const type = {
  caption: { text_size: 13, line_height: "17px", font_weight: 400 },
  body: { text_size: 14, line_height: "18px", font_weight: 400 },
  title: { text_size: 14, line_height: "18px", font_weight: 450 },
  heading: { text_size: 14, line_height: "19px", font_weight: 500 },
} as const;

const code = (id: number) => (id < 0 ? "Creating…" : `ENG-${id}`);

const hover = (el: { bg(color: string): void }) => {
  el.bg("#232326");
};

const focused = (el: { bg(color: string): void }) => {
  el.bg("#383750");
};

const primaryHover = (el: { bg(color: string): void }) => {
  el.bg("#776FEC");
};

function icon(h: H, name: Icon, color: Color = dim, size = 16) {
  return h.el(name).prop("style", { size, text_color: color, flex_none: true });
}

function label(h: H, name: Task["label"]) {
  return h.row
    .style({ items_center: true, gap: 5, ...type.caption, text_color: "#C2C2C9" })
    .children(h.div.style({ size: 6, rounded: 3, bg: dots[name] }), name);
}

function priority(h: H, value: Task["priority"]) {
  return icon(h, value, value === "Urgent" ? "#FA9161" : dim, 15);
}

function cap(h: H, key: string) {
  return h.div
    .style({
      px: 5,
      py: 1,
      border: hairline,
      rounded: 4,
      border_color: dialogEdge,
      text_size: 11,
      text_color: "#B6B7C1",
    })
    .children(key);
}

function control(h: H, name: string, message: typeof Message.Type, disabled = false) {
  return h.button
    .attr("accessibility_label", name)
    .prop("disabled", disabled)
    .prop("tab_stop", !disabled)
    .prop("focus", focused)
    .prop("hover", hover)
    .on("click", message)
    .style({
      h: 27,
      px: 8,
      gap: 6,
      items_center: true,
      justify_center: true,
      rounded: 6,
      ...type.caption,
      text_color: "#C9C9D0",
      cursor_pointer: !disabled,
      opacity: disabled ? 0.45 : 1,
    });
}

function primary(h: H, name: string, message: typeof Message.Type, disabled: boolean) {
  return control(h, name, message, disabled).prop("hover", primaryHover).style({
    bg: "#665ED9",
    text_color: "#FFFFFF",
    px: 10,
    font_weight: 500,
    border: hairline,
    border_color: "#746DE0",
  });
}

const stageName = { Backlog: "Backlog", Active: "In Progress", Done: "Done" } as const;

function issueId(h: H, task: Task, active: boolean) {
  return h.div
    .style({ ...type.caption, text_color: active ? violet : dim })
    .children(code(task.id));
}

function issueTitle(h: H, task: Task) {
  return h.div
    .style({ ...type.title, flex_1: true, min_w: 0, whitespace_normal: true, text_color: ink })
    .children(task.title);
}

// Keep unchanged card bodies mounted while pointer movement updates the drop targets.
function cardContent(h: H, task: Task, active: boolean) {
  return h.column.style({ w_full: true, gap: 5 }).children(
    h.row
      .style({ items_center: true, justify_between: true })
      .children(issueId(h, task, active), priority(h, task.priority)),
    h.row
      .style({ gap: 6, items_stretch: true })
      .children(
        h.column
          .style({ pt: 1, flex_none: true })
          .children(icon(h, task.stage, status[task.stage], 16)),
        issueTitle(h, task),
      ),
    h.row.style({ pt: 7, pb: 2 }).children(
      h.row
        .style({
          px: 8,
          h: 24,
          items_center: true,
          border: hairline,
          border_color: edge,
          rounded: 12,
        })
        .children(label(h, task.label)),
    ),
  );
}

function preview(h: H, drag: NonNullable<State["drag"]>, task: Task) {
  if (!drag.position) return undefined;

  return h.column
    .style({
      absolute: true,
      left: drag.position.x - drag.offset.x,
      top: drag.position.y - drag.offset.y,
      w: drag.width,
      px: 12,
      py: 10,
      bg: "#26262B",
      rounded: 10,
      shadow_lg: true,
      border: hairline,
      border_color: "#54536D",
      cursor_grabbing: true,
    })
    .children(h.lazy(cardContent, task, true));
}

// Resolve the target from native bounds, including when a column is scrolled.
// A release can arrive before GPUI paints the first preview frame.
function dropArea(h: H, pressed: boolean, above: Target, below: Target = above) {
  const target = (event: Gpui.MouseButtonEvent | Gpui.MouseMoveEvent) =>
    event.bounds && event.local_position && event.local_position.y >= event.bounds.height / 2
      ? below
      : above;

  const area = h.column.on("mouse_up", (event) => Message.Drop({ target: target(event) }));

  return pressed
    ? area.on("mouse_move", (event) =>
        Message.Drag({ position: event.position, over: target(event) }),
      )
    : area;
}

function issues(
  h: H,
  all: ReadonlyArray<Task>,
  list: boolean,
  selected: number | null,
  locked: boolean,
  filter: Filter,
  byPriority: boolean,
  pressed: boolean,
  dragging: number | null,
  over: Task["stage"] | null,
  before: number | null,
) {
  const rows = visibleIssues(all, { filter, byPriority });

  const card = (task: Task) => {
    const active = selected === task.id;

    if (dragging === task.id) {
      // Remove the pressed button during the drag. Releasing over the source
      // (even after Escape) must not synthesize a click and open the editor.
      return h.column
        .style({ w_full: true, px: 12, py: 10, bg: panel, rounded: 10, opacity: 0.3 })
        .children(h.lazy(cardContent, task, false));
    }

    const disabled = locked || task.id < 0;

    let button = h.button
      .key(String(task.id))
      .attr("accessibility_label", `Edit ${code(task.id)}`)
      .prop("disabled", disabled)
      .prop("tab_stop", !disabled)
      .prop("focus", focused)
      .prop("hover", hover)
      .on("click", Message.Edit({ id: task.id }))
      .style({
        flex_none: true,
        w_full: true,
        px: 12,
        cursor_pointer: list && !disabled,
        cursor_grab: !list && !disabled,
        bg: active ? "#24242E" : list ? surface : panel,
        border: hairline,
        border_color: active ? "#4F4E70" : "#00000000",
        rounded: list ? 5 : 10,
        py: list ? 11 : 10,
      });

    if (!list && !disabled) {
      button = button.on("mouse_down", (event) =>
        Message.Press({
          id: task.id,
          start: event.position,
          offset: event.local_position ?? { x: 0, y: 0 },
          width: event.bounds?.width ?? 240,
        }),
      );
    }

    return list
      ? button.children(
          h.row
            .style({ w_full: true, items_center: true, gap: 14 })
            .children(
              priority(h, task.priority),
              issueId(h, task, active),
              issueTitle(h, task),
              label(h, task.label),
            ),
        )
      : button.children(h.lazy(cardContent, task, active));
  };

  const columns = stages.filter((stage) => {
    if (filter === "Completed") return stage === "Done";
    if (filter === "Open") return stage !== "Done";
    return true;
  });
  const groups = columns.map((stage) => {
    const items = rows.filter((row) => row.stage === stage);
    const create = Message.New({ stage });
    const target = stage === over;
    const end = { stage, beforeId: null };

    const body = items.length
      ? items.map((task, index) => {
          if (list) return card(task);

          const next = items[index + 1];
          const showLine = target && !byPriority && dragging !== task.id;
          const line = { absolute: true, w_full: true, h: 2, rounded: 1, bg: violet } as const;

          return dropArea(
            h,
            pressed,
            { stage, beforeId: task.id },
            { stage, beforeId: next?.id ?? null },
          )
            .key(String(task.id))
            .style({ pb: 7, flex_none: true })
            .children(
              card(task),
              showLine && before === task.id && h.div.style({ ...line, top: index === 0 ? 0 : -4 }),
              showLine && !next && before === null && h.div.style({ ...line, top: "100%" }),
            );
        })
      : control(h, `Create first issue in ${stage}`, create, locked)
          .style({
            w_full: true,
            h: 30,
            rounded: 15,
            bg: "#161618",
            border: hairline,
            border_color: edge,
            text_color: dim,
          })
          .children(icon(h, "plus", dim, 14), "Add issue");

    const column = list ? h.column : dropArea(h, pressed, end);
    const background = target ? "#1B1B29" : "#0F0F11";

    return column
      .key(stage)
      .style({
        min_w: list ? 0 : 185,
        flex_1: !list,
        flex_none: list,
        bg: list ? surface : background,
        rounded: 7,
        px: list ? 0 : 9,
        pb: 8,
      })
      .children(
        h.row
          .style({
            // Center the status icon and the + button on the cards' icons below.
            pl: 12,
            pr: 6.5,
            pb: list ? 0 : 5,
            items_center: true,
            gap: 9,
            h: list ? 38 : 57,
            flex_none: true,
            bg: list ? panel : background,
            rounded: 7,
          })
          .children(
            icon(h, stage, status[stage]),
            h.div.style(type.title).children(stageName[stage]),
            h.div.style({ text_color: dim }).children(String(items.length)),
            h.div.style({ flex_1: true }),
            control(h, `New issue in ${stage}`, create, locked)
              .prop("tooltip", `New issue in ${stageName[stage]}`)
              .style({ px: 0, size: 26, rounded: 13 })
              .children(icon(h, "plus", dim, 14)),
          ),
        list
          ? body
          : h.column.style({ flex_1: true, min_h: 0, overflow_y_scroll: true }).children(body),
      );
  });

  return (list ? h.column : h.row)
    .style({
      flex_1: true,
      min_h: 0,
      min_w: 0,
      px: 8,
      pt: 3,
      gap: list ? 0 : 8,
      items_stretch: true,
      overflow_y_scroll: list,
      overflow_x_scroll: !list,
    })
    .children(groups);
}

function dialog(h: H, width: number) {
  return h.column.style({
    w: "94%",
    max_w: width,
    bg: panel,
    border: hairline,
    border_color: dialogEdge,
    rounded: 12,
    shadow_lg: true,
  });
}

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

  return h.column
    .style({
      absolute: true,
      inset_0: true,
      bg: "#05050899",
      items_center: true,
      justify_center: true,
      pb: 54,
    })
    .children(content);
}

const viewIcons = { "All issues": "layers", Open: "open", Completed: "closed" } as const;
const sidebarWidth = { w: "22%", min_w: 211, max_w: 268, flex_none: true } as const;

function tool(
  h: H,
  name: string,
  glyph: Icon,
  message: typeof Message.Type,
  disabled: boolean,
  color: Color = dim,
) {
  return control(h, name, message, disabled)
    .prop("tooltip", name)
    .style({ size: 30, h: 30, px: 0, rounded: 15 })
    .children(icon(h, glyph, color));
}

function titlebar(h: H, model: State, locked: boolean) {
  return h.row
    .dragRegion()
    .style({ flex_none: true, h: 44, items_center: true })
    .children(
      h.row
        // Clear the macOS traffic lights. With the sidebar open, align the toggle
        // with the compose button at the right edge of the sidebar header.
        .style(
          model.sidebar
            ? { ...sidebarWidth, pl: 96, pr: 12, items_center: true }
            : { w: 128, pl: 96, items_center: true },
        )
        .children(
          model.sidebar && h.div.style({ flex_1: true }),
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

function navigation(h: H, filter: Filter, list: boolean, favorite: boolean, locked: boolean) {
  const all = Message.Filter({ filter: "All issues" });

  const item = (
    name: string,
    action: typeof Message.Type,
    glyph: ReturnType<typeof icon> | Gpui.Element<typeof Message.Type, never, "div">,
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
    h.el("fade").prop("style", { w: hairline, flex_none: true }),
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

function toolbar(h: H, model: State, locked: boolean, waiting: boolean) {
  const round = { bg: "#1E1E20", border: hairline, border_color: edge } as const;
  const filter = model.filter;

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
          model.favorite ? "Remove from favorites" : "Add to favorites",
          model.favorite ? "star" : "unstar",
          Message.Favorite(),
          locked,
          model.favorite ? "#FFC800" : dim,
        ),
        h.div.style({ flex_1: true }),
        model.pending && h.div.style({ ...type.caption, text_color: faint }).children("Saving…"),
        tool(h, "Refresh", "refresh", Message.Reload(), locked || waiting || !!model.pending),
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
      tool(
        h,
        "Sort by priority",
        "sort",
        Message.Sort(),
        locked,
        model.byPriority ? violet : dim,
      ).style({ ...round, bg: model.byPriority ? "#2B293F" : round.bg }),
      tool(
        h,
        model.list ? "Show board" : "Show list",
        model.list ? "board" : "list",
        Message.Layout({ list: !model.list }),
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

export function renderBoard(h: H, model: State, tasks: Atom.Type<typeof listTasks>) {
  const failure = model.failures[0];
  const locked = !!model.editor || model.deleting || model.help;
  const drag = model.drag;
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
      toolbar(h, model, locked, tasks.waiting),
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
        ? h.lazy(
            issues,
            tasks.value,
            model.list,
            model.selected,
            locked,
            model.filter,
            model.byPriority,
            !!drag,
            dragged?.id ?? null,
            drag?.over?.stage ?? null,
            drag?.over?.beforeId ?? null,
          )
        : h.div
            .style({ flex_1: true, p: 22, text_color: dim })
            .children(
              tasks._tag === "Failure"
                ? "Could not load issues. Check the local server and press R to refresh."
                : "Loading issues…",
            ),
    );

  let workspace = h.column.id("workspace").on("mouse_up", Message.Drop({ target: null }));

  if (drag) {
    workspace = workspace
      .on("mouse_move", ({ position }) => Message.Drag({ position, over: null }))
      .on("hover", (inside) => (inside ? undefined : Message.CancelDrag()));
  }

  return workspace
    .style({ size_full: true, bg: chrome, text_color: ink, ...type.body, font_family: family })
    .children(
      titlebar(h, model, locked),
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
          model.sidebar && h.lazy(navigation, model.filter, model.list, model.favorite, locked),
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
