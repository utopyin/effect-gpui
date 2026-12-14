import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Gpui } from "effect-gpui";
import { stages, Task } from "../rpc.ts";
import { Filter, Focus, Stage, visibleIssues } from "./model.ts";
import {
  code,
  control,
  dim,
  edge,
  focused,
  hairline,
  hover,
  icon,
  ink,
  label,
  panel,
  priority,
  stageName,
  status,
  surface,
  type,
  violet,
} from "./ui.ts";

const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
const Target = Schema.Struct({ stage: Stage, beforeId: Schema.NullOr(Schema.Int) });

type Target = typeof Target.Type;
const Press = { id: Schema.Int, start: Point, offset: Point, width: Schema.Finite };

const Drag = Schema.Struct({
  ...Press,
  position: Schema.NullOr(Point),
  over: Schema.NullOr(Target),
});

export type Gesture = typeof Drag.Type;
const gesture = { Press, Drag: { position: Point, over: Schema.NullOr(Target) } };

export const PointerMessage = UiSchema.TaggedEnum({ ...gesture, Cancel: {} });

// Pointer motion is synchronous, local to this window and never restored.
export const Pointer = Component.define({
  name: "Pointer",
  model: Schema.NullOr(Drag),
  message: PointerMessage,
  shares: { value: ({ model }) => model, receives: ["Press", "Drag", "Cancel"] },
}).make({
  init: () => null,
  update: ({ model }, message) => {
    switch (message._tag) {
      case "Press": {
        const { id, start, offset, width } = message;
        return { id, start, offset, width, position: null, over: null };
      }
      case "Drag":
        return model ? { ...model, position: message.position, over: message.over } : model;
      case "Cancel":
        return null;
    }
  },
});

const actions = { New: { stage: Stage }, Edit: { id: Schema.Int } };

const Message = UiSchema.TaggedEnum({
  ...actions,
  ...gesture,
  Drop: { target: Schema.NullOr(Target) },
});
const Event = UiSchema.TaggedEnum({
  ...actions,
  Move: { id: Schema.Int, stage: Stage, beforeId: Schema.NullOr(Schema.Int) },
  Focus: { target: Focus },
});

type H = Gpui.H<typeof Message.Type>;

export function isDragging(drag: Gesture, position: Gpui.Point) {
  return !!drag.position || Math.hypot(position.x - drag.start.x, position.y - drag.start.y) >= 5;
}

export const Kanban = Gpui.component({
  name: "Kanban",
  props: Schema.Struct({
    rows: Schema.Array(Task),
    selected: Schema.NullOr(Schema.Int),
    filter: Filter,
    byPriority: Schema.Boolean,
    list: Schema.Boolean,
    locked: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  events: Event,
  reads: { drag: Pointer },
}).make({
  init: () => null,
  update: ($, message) => {
    const { drag } = $.reads;
    const { locked, list, rows, byPriority, filter } = $.props;
    const focus = Event.Focus({ target: Focus.Workspace() });
    const cancel = () => $.send(Pointer, PointerMessage.Cancel()).emit(focus);

    switch (message._tag) {
      case "New":
        return $.emit(message);
      case "Edit":
        return drag?.position ? cancel() : $.send(Pointer, PointerMessage.Cancel()).emit(message);
      case "Press": {
        if (message.id < 0 || locked || list) return null;
        return $.send(Pointer, message);
      }
      case "Drag": {
        if (!drag || !isDragging(drag, message.position)) return null;
        const step = $.send(Pointer, message);
        return drag.position ? step : step.emit(focus);
      }
      case "Drop": {
        if (!drag) return null;

        const { target } = message;
        const visible = visibleIssues(rows, { filter, byPriority });
        const task = visible.find((row) => row.id === drag.id);

        if (!task || !target || target.beforeId === task.id) return cancel();

        if (task.stage === target.stage) {
          if (byPriority) return cancel();
          const column = visible.filter((row) => row.stage === task.stage);
          if ((column[column.indexOf(task) + 1]?.id ?? null) === target.beforeId) return cancel();
        }

        const beforeId =
          byPriority || (target.beforeId !== null && target.beforeId < 0) ? null : target.beforeId;

        return $.send(Pointer, PointerMessage.Cancel()).emit(
          Event.Move({ id: task.id, stage: target.stage, beforeId }),
        );
      }
    }
  },
  view: (h) => {
    const { rows, list, selected, locked, filter, byPriority } = h.props;
    const { drag } = h.reads;

    return h.lazy(
      issues,
      rows,
      list,
      selected,
      locked,
      filter,
      byPriority,
      !!drag,
      drag?.position ? drag.id : null,
      drag?.over?.stage ?? null,
      drag?.over?.beforeId ?? null,
    );
  },
});

function issueId<Msg>(h: Gpui.H<Msg>, task: Task, active: boolean) {
  return h.div
    .style({ ...type.caption, text_color: active ? violet : dim })
    .children(code(task.id));
}

function issueTitle<Msg>(h: Gpui.H<Msg>, task: Task) {
  return h.div
    .style({ ...type.title, flex_1: true, min_w: 0, whitespace_normal: true, text_color: ink })
    .children(task.title);
}

function listContent(h: H, task: Task, active: boolean) {
  return h.row
    .style({ w_full: true, items_center: true, gap: 14 })
    .children(
      priority(h, task.priority),
      issueId(h, task, active),
      issueTitle(h, task),
      label(h, task.label),
    );
}

// Keep unchanged card bodies mounted while pointer movement updates the drop targets.
function cardContent<Msg>(h: Gpui.H<Msg>, task: Task, active: boolean) {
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

export function preview<Msg>(h: Gpui.H<Msg>, drag: Gesture, task: Task) {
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

    return button.children(
      list ? h.lazy(listContent, task, active) : h.lazy(cardContent, task, active),
    );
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
