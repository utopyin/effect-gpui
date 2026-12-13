import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const stages = ["Backlog", "Active", "Done"] as const;
export const labels = ["Feature", "Improvement", "Design", "Bug"] as const;
export const priorities = ["Low", "Medium", "High", "Urgent"] as const;
const Stage = Schema.Literals(stages);
const Title = Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(120));

const fields = {
  title: Title,
  stage: Stage,
  label: Schema.Literals(labels),
  priority: Schema.Literals(priorities),
};

export const Task = Schema.Struct({
  id: Schema.Int,
  ...fields,
  position: Schema.optional(Schema.NullOr(Schema.Int)),
});
export type Task = typeof Task.Type;

export const Change = Schema.TaggedUnion({
  Create: fields,
  Update: { id: Schema.Int, ...fields },
  Move: { id: Schema.Int, stage: Stage, beforeId: Schema.optional(Schema.NullOr(Schema.Int)) },
  Delete: { id: Schema.Int },
});
const BoardError = Schema.Literals(["StorageUnavailable", "TaskNotFound"]);

export const BoardRpc = RpcGroup.make(
  Rpc.make("ListTasks", { success: Schema.Array(Task), error: BoardError }),
  Rpc.make("ChangeTask", { payload: Change, error: BoardError }),
);
