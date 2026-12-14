import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Change, labels, priorities, stages, Task } from "../rpc.ts";

const Stage = Schema.Literals(stages);
const Point = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
const Target = Schema.Struct({ stage: Stage, beforeId: Schema.NullOr(Schema.Int) });

export type Target = typeof Target.Type;
const Press = { id: Schema.Int, start: Point, offset: Point, width: Schema.Finite };

const Drag = Schema.Struct({
  ...Press,
  position: Schema.NullOr(Point),
  over: Schema.NullOr(Target),
});

const Field = Schema.Literals(["priority", "label"]);

const Editor = Schema.Struct({
  id: Schema.NullOr(Schema.Int),
  title: Schema.String,
  stage: Stage,
  priority: Schema.Literals(priorities),
  label: Schema.Literals(labels),
});

export const views = ["All issues", "Open", "Completed"] as const;
export const Filter = Schema.Literals([...views, ...labels]);

export type Filter = typeof Filter.Type;

export function isView(filter: Filter): filter is (typeof views)[number] {
  return views.some((view) => view === filter);
}

export function matches(issue: Task, filter: Filter) {
  switch (filter) {
    case "All issues":
      return true;
    case "Open":
      return issue.stage !== "Done";
    case "Completed":
      return issue.stage === "Done";
    default:
      return issue.label === filter;
  }
}

const Write = Schema.Struct({
  payload: Change,
  draft: Schema.NullOr(Editor),
  interrupted: Schema.optional(Schema.Boolean),
});

export type Write = typeof Write.Type;

const Pending = Schema.Struct({
  rows: Schema.Array(Task),
  writes: Schema.NonEmptyArray(Write),
});

export const Model = Schema.Struct({
  drag: Schema.NullOr(Drag),
  editor: Schema.NullOr(Editor),
  picker: Schema.NullOr(Field),
  selected: Schema.NullOr(Schema.Int),
  list: Schema.Boolean,
  sidebar: Schema.Boolean,
  filter: Filter,
  byPriority: Schema.Boolean,
  help: Schema.Boolean,
  deleting: Schema.Boolean,
  pending: Schema.Union([Schema.Literal(false), Pending]),
  failures: Schema.Array(Write),
  saveError: Schema.Boolean,
});
export type State = typeof Model.Type;

export const Focus = UiSchema.TaggedEnum({
  Workspace: {},
  Title: { value: Schema.optional(Schema.String) },
});

export const navigation = {
  New: { stage: Stage },
  Layout: { list: Schema.Boolean },
  Filter: { filter: Filter },
  Help: {},
};

export const Message = UiSchema.TaggedEnum({
  ...navigation,
  Press,
  Drag: { position: Point, over: Schema.NullOr(Target) },
  Drop: { target: Schema.NullOr(Target) },
  CancelDrag: {},
  Edit: { id: Schema.Int },
  Draft: { title: Schema.String },
  Stage: { stage: Stage },
  Pick: { field: Field },
  Priority: { priority: Schema.Literals(priorities) },
  Label: { label: Schema.Literals(labels) },
  Submit: {},
  Cancel: {},
  Delete: {},
  Stored: {},
  Failed: {},
  Review: {},
  Dismiss: {},
  Reload: {},
  Sidebar: {},
  Favorite: {},
  Sort: {},
  Key: { key: Schema.String },
});

export function valid(title: string) {
  return title.trim().length > 0 && title.trim().length <= 120;
}

export function visibleIssues(
  rows: ReadonlyArray<Task>,
  state: Pick<State, "filter" | "byPriority">,
) {
  const visible = rows.filter((row) => matches(row, state.filter));

  if (state.byPriority)
    visible.sort((a, b) => priorities.indexOf(b.priority) - priorities.indexOf(a.priority));

  return visible;
}
