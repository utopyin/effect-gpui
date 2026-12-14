import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Change, labels, priorities, stages, Task } from "../rpc.ts";

export const Stage = Schema.Literals(stages);
export const Draft = Schema.Struct({
  id: Schema.NullOr(Schema.Int),
  title: Schema.String,
  stage: Stage,
  priority: Schema.Literals(priorities),
  label: Schema.Literals(labels),
});

export type Draft = typeof Draft.Type;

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

export const Write = Schema.Struct({
  payload: Change,
  draft: Schema.NullOr(Draft),
  interrupted: Schema.optional(Schema.Boolean),
});

export type Write = typeof Write.Type;

const Pending = Schema.Struct({
  rows: Schema.Array(Task),
  writes: Schema.NonEmptyArray(Write),
});

export const Model = Schema.Struct({
  selected: Schema.NullOr(Schema.Int),
  list: Schema.Boolean,
  sidebar: Schema.Boolean,
  filter: Filter,
  byPriority: Schema.Boolean,
  help: Schema.Boolean,
  pending: Schema.Union([Schema.Literal(false), Pending]),
  failures: Schema.Array(Write),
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
  Edit: { id: Schema.Int },
  RequestDelete: { id: Schema.Int },
  Select: { id: Schema.NullOr(Schema.Int) },
  Move: { id: Schema.Int, stage: Stage, beforeId: Schema.NullOr(Schema.Int) },
  Save: { write: Write },
  Focus: { target: Focus },
  Outside: { position: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }) },
  CancelDrag: {},
  Stored: {},
  Failed: {},
  Favorite: {},
  Review: {},
  Dismiss: {},
  Reload: {},
  Sidebar: {},
  Sort: {},
  Key: { key: Schema.String },
});

export function visibleIssues(
  rows: ReadonlyArray<Task>,
  state: Pick<State, "filter" | "byPriority">,
) {
  const visible = rows.filter((row) => matches(row, state.filter));

  if (state.byPriority)
    visible.sort((a, b) => priorities.indexOf(b.priority) - priorities.indexOf(a.priority));

  return visible;
}
