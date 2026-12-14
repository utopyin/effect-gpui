import { Gpui } from "effect-gpui";
import * as Desktop from "effect-gpui/desktop";
import type { Atom } from "effect/reactivity";
import { Component } from "effect/ui";
import { changeTask, listTasks, type TaskMutation } from "./atoms.ts";
import { Editing, EditorMessage, Input, openEditor } from "./editor.ts";
import { Pointer, PointerMessage, isDragging } from "./kanban.ts";
import { shortcut } from "./keyboard.ts";
import { renderBoard } from "./layout.ts";
import { Focus, Message, Model, isView, type Draft } from "./model.ts";
import { makeWrites } from "./optimistic.ts";
import { Favorite } from "./sidebar.ts";

export { Message } from "./model.ts";

export function makeBoard(
  query: Atom.Atom<Atom.Type<typeof listTasks>>,
  mutation: TaskMutation = changeTask,
) {
  const Writes = makeWrites(query, mutation);

  const Board = Gpui.component({
    name: "TaskBoard",
    model: Model,
    message: Message,
    events: Focus,
    reads: {
      writes: Writes.state,
      rejected: {
        provider: Writes.rejected,
        onChange: (write) => (write ? Message.SaveFailed({ write }) : undefined),
      },
      editing: Editing,
      drag: Pointer,
      favorite: Favorite,
    },
  });

  const enqueue = Board.update("Save", ($, { write }) => {
    const { payload } = write;

    return $.evolve({
      selected: payload._tag === "Delete" || payload._tag === "Create" ? null : payload.id,
    })
      .run(Writes.enqueue(write))
      .emit(Focus.Workspace());
  });

  return Board.make({
    init: () => ({
      selected: null,
      list: false,
      help: false,
      sidebar: true,
      filter: "All issues",
      byPriority: false,
    }),
    update: ($, message) => {
      const { model } = $;

      const {
        editing,
        drag,
        writes: { tasks, saving, failure },
      } = $.reads;
      const rows = tasks._tag === "Success" ? tasks.value : [];

      const open = (draft: Draft, failed = false) =>
        $.evolve({ selected: draft.id })
          .run(openEditor(draft, failed))
          .emit(Focus.Title({ value: draft.title }));

      if (message._tag === "Key") {
        const { key } = message;

        if (key === "f11") return $.run(Desktop.ToggleFullscreen.make());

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
            : // Arrows take the keyboard back from a tab-focused button, so
              // the next Enter opens the selection.
              $.evolve({ selected: message.id }).emit(Focus.Workspace());
        case "RequestDelete":
          return $.run(Input.set(EditorMessage.Delete({ id: message.id })));
        case "SaveFailed": {
          const { write } = message;
          if (!write.draft || editing || drag || model.help) return model;
          return open(write.draft, true).run(Writes.dismiss(write));
        }
        case "Dismiss":
          return failure ? $.run(Writes.dismiss(failure)).emit(Focus.Workspace()) : model;
        case "Review":
          if (!failure?.draft || editing) return model;
          return open(failure.draft).run(Writes.dismiss(failure));
        case "Reload":
          if (saving) return model;
          return $.run(Writes.refresh()).emit(Focus.Workspace());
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
      const {
        writes: { tasks, saving, failure },
        editing,
        favorite,
        drag,
      } = h.reads;

      return renderBoard(h, model, tasks, { failure, pending: saving, editing, favorite, drag });
    },
  }).pipe(Component.provide([Pointer]));
}

export const Board = makeBoard(listTasks);
