import { Gpui } from "effect-gpui";
import { AsyncResult, type Atom } from "effect/reactivity";
import { Component, UiAtom } from "effect/ui";
import { changeTask, listTasks, saveTask, type TaskMutation } from "./atoms.ts";
import { Editing, EditorMessage, Input, openEditor } from "./editor.ts";
import { Pointer, PointerMessage, isDragging } from "./kanban.ts";
import { shortcut } from "./keyboard.ts";
import { renderBoard } from "./layout.ts";
import { Focus, Message, Model, isView, type Draft } from "./model.ts";
import { apply, project } from "./optimistic.ts";
import { Favorite } from "./sidebar.ts";

export { Message } from "./model.ts";

export function makeBoard(
  query: Atom.Atom<Atom.Type<typeof listTasks>>,
  mutation: TaskMutation = changeTask,
) {
  const Write = UiAtom.share(saveTask(query, mutation), { name: "Write" });
  const Tasks = UiAtom.share(query, { name: "Tasks" });

  const Board = Gpui.component({
    name: "TaskBoard",
    model: Model,
    restore: (model) => ({
      ...model,
      pending: false as const,
      // Never replay an interrupted RPC. Keep drafts available for manual review.
      failures: model.pending
        ? [
            ...model.failures,
            ...model.pending.writes.map((write) => ({ ...write, interrupted: true })),
          ]
        : model.failures,
    }),
    message: Message,
    events: Focus,
    reads: {
      tasks: Tasks,
      editing: Editing,
      drag: Pointer,
      favorite: Favorite,
      write: {
        provider: Write,
        onChange: (result) =>
          result.waiting || result._tag === "Initial"
            ? undefined
            : result._tag === "Success"
              ? Message.Stored()
              : Message.Failed(),
      },
    },
  });

  const enqueue = Board.update("Save", ($, { write }) => {
    const { payload } = write;
    const { pending } = $.model;
    const tasks = $.reads.tasks;
    const rows = pending ? pending.rows : tasks._tag === "Success" ? tasks.value : [];
    const writes = pending ? ([...pending.writes, write] as const) : ([write] as const);

    const next = $.evolve({
      pending: { rows: apply(rows, payload, -writes.length), writes },
      selected: payload._tag === "Delete" || payload._tag === "Create" ? null : payload.id,
    }).emit(Focus.Workspace());

    return pending ? next : next.run(Write.set(payload));
  });

  return Board.make({
    init: () => ({
      selected: null,
      list: false,
      help: false,
      pending: false,
      failures: [],
      sidebar: true,
      filter: "All issues",
      byPriority: false,
    }),
    update: ($, message) => {
      const { model } = $;

      const { editing, drag, tasks } = $.reads;
      const { pending, failures } = model;
      const rows = pending ? pending.rows : tasks._tag === "Success" ? tasks.value : [];

      const open = (
        draft: Draft,
        failed = false,
        changes: Partial<Pick<typeof model, "pending" | "failures">> = {},
      ) =>
        $.evolve({ selected: draft.id, ...changes })
          .run(openEditor(draft, failed))
          .emit(Focus.Title({ value: draft.title }));

      if (message._tag === "Key") {
        const { key } = message;

        if (drag)
          return key === "escape"
            ? $.send(Pointer, PointerMessage.Cancel()).emit(Focus.Workspace())
            : model;

        if (editing) {
          if (key === "escape") return $.run(Input.set(EditorMessage.Escape()));
          if (key === "enter") return $.run(Input.set(EditorMessage.Confirm()));
          return model;
        }

        const action = shortcut(key, model, rows);
        if (!action) return model;

        message = action;
      }

      switch (message._tag) {
        case "Select":
          return message.id === null
            ? $.evolve({ selected: null }).emit(Focus.Workspace())
            : $.evolve({ selected: message.id });
        case "RequestDelete":
          return $.run(Input.set(EditorMessage.Delete({ id: message.id })));
        case "Stored":
        case "Failed": {
          if (!pending) return model;

          const [finished, next, ...rest] = pending.writes;
          const failed = message._tag === "Failed";

          // Rebase the remaining edits on the latest server rows. Only the head
          // ever owns the mutation atom, so rapid edits can't cancel one another.
          if (next) {
            const writes = [next, ...rest] as const;

            return $.evolve({
              pending: {
                rows: tasks._tag === "Success" ? project(tasks.value, writes) : rows,
                writes,
              },
              failures: failed ? [...failures, finished] : failures,
            }).run(Write.set(next.payload));
          }

          if (!failed) return $.evolve({ pending: false });

          if (
            finished.payload._tag !== "Delete" &&
            finished.draft &&
            !editing &&
            !drag &&
            !model.help
          ) {
            return open(finished.draft, true, { pending: false });
          }

          return $.evolve({ pending: false, failures: [...failures, finished] });
        }
        case "Dismiss":
          return $.evolve({ failures: failures.slice(1) }).emit(Focus.Workspace());
        case "Review": {
          const draft = failures[0]?.draft;
          if (!draft || editing) return model;
          return open(draft, false, { failures: failures.slice(1) });
        }
        case "Reload":
          if (pending) return model;
          return $.run(Tasks.refresh()).emit(Focus.Workspace());
        case "Outside": {
          if (!drag || !isDragging(drag, message.position)) return model;

          const step = $.send(
            Pointer,
            PointerMessage.Drag({ position: message.position, over: null }),
          );

          return drag.position ? step : step.emit(Focus.Workspace());
        }
        case "CancelDrag":
          return drag ? $.send(Pointer, PointerMessage.Cancel()).emit(Focus.Workspace()) : model;
        case "Favorite":
          return $.run(Favorite.set(!$.reads.favorite)).emit(Focus.Workspace());
        case "Sidebar":
          return $.evolve({ sidebar: !model.sidebar }).emit(Focus.Workspace());
        case "Filter":
          return $.evolve({ filter: message.filter, selected: null }).emit(Focus.Workspace());
        case "Sort":
          return $.evolve({ byPriority: !model.byPriority }).emit(Focus.Workspace());
        case "Layout":
          return $.evolve({ list: message.list }).emit(Focus.Workspace());
        case "Help":
          return $.evolve({ help: !model.help }).emit(Focus.Workspace());
        case "New":
          if (editing || tasks._tag !== "Success") return model;

          return open({
            id: null,
            stage: model.filter === "Completed" ? "Done" : message.stage,
            title: "",
            label: isView(model.filter) ? "Feature" : model.filter,
            priority: "Medium",
          });
        case "Edit": {
          const task = rows.find((row) => row.id === message.id);

          if (editing || !task || task.id < 0) return model;

          const { position: _position, ...draft } = task;

          return open(draft);
        }
        case "Focus":
          return $.emit(message.target);
        case "Move":
          return enqueue($, Message.Save({ write: { payload: message, draft: null } }));
        case "Save":
          return enqueue($, message);
      }
    },
    view: (h, model) => {
      const { tasks, editing, favorite, drag } = h.reads;
      const { pending, failures } = model;

      return renderBoard(h, model, pending ? AsyncResult.success(pending.rows) : tasks, {
        failure: failures[0],
        pending: !!pending,
        editing,
        favorite,
        drag,
      });
    },
  }).pipe(Component.provide([Pointer]));
}

export const Board = makeBoard(listTasks);
