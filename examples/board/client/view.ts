import { AsyncResult, type Atom } from "effect/reactivity";
import { UiAtom } from "effect/ui";
import { Gpui } from "effect-gpui";
import { stages, type Change, type Task } from "../rpc.ts";
import { changeTask, listTasks, saveTask, type TaskMutation } from "./atoms.ts";
import { Focus, Message, Model, isView, matches, valid, visibleIssues } from "./model.ts";
import { apply, project } from "./optimistic.ts";
import { renderBoard } from "./layout.ts";
import { Favorite } from "./sidebar.ts";

export { Message } from "./model.ts";

// Use the same column-major order in the list and for keyboard navigation.
function neighbour(rows: ReadonlyArray<Task>, current: Task | undefined, key: string) {
  const groups = stages.map((stage) => rows.filter((row) => row.stage === stage));
  const ordered = groups.flat();

  if (!current) return ordered[0];

  if (key === "left" || key === "right") {
    const index = stages.indexOf(current.stage);
    const offset = groups[index]!.indexOf(current);
    const step = key === "left" ? -1 : 1;

    for (let i = index + step; groups[i]; i += step) {
      const group = groups[i]!;
      if (group.length) return group[Math.min(offset, group.length - 1)];
    }

    return current;
  }

  return ordered[ordered.indexOf(current) + (key === "up" || key === "k" ? -1 : 1)] ?? current;
}

export function makeBoard(
  query: Atom.Atom<Atom.Type<typeof listTasks>>,
  mutation: TaskMutation = changeTask,
) {
  const Write = UiAtom.share(saveTask(query, mutation), { name: "Write" });
  const Tasks = UiAtom.share(query, { name: "Tasks" });

  return Gpui.component({
    name: "TaskBoard",
    model: Model,
    restore: (model) => ({
      ...model,
      drag: null,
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
  }).make({
    init: () => ({
      drag: null,
      editor: null,
      picker: null,
      selected: null,
      list: false,
      help: false,
      deleting: false,
      pending: false,
      failures: [],
      saveError: false,
      sidebar: true,
      filter: "All issues",
      byPriority: false,
    }),
    update: ($, message) => {
      const { model } = $;
      const { editor, deleting, drag, pending, failures } = model;
      const result = $.reads.tasks;
      const rows = pending ? pending.rows : result._tag === "Success" ? result.value : [];
      const selected = rows.find((row) => row.id === model.selected && matches(row, model.filter));

      if (message._tag === "Stored" || message._tag === "Failed") {
        if (!pending) return model;

        const [finished, next, ...rest] = pending.writes;
        const failed = message._tag === "Failed";

        // Rebase the remaining edits on the latest server rows. Only the head
        // ever owns the mutation atom, so rapid edits can't cancel one another.
        if (next) {
          const writes = [next, ...rest] as const;

          return $.evolve({
            pending: {
              rows: result._tag === "Success" ? project(result.value, writes) : rows,
              writes,
            },
            failures: failed ? [...failures, finished] : failures,
          }).run(Write.set(next.payload));
        }

        if (!failed) return $.evolve({ pending: false });

        if (
          finished.payload._tag !== "Delete" &&
          finished.draft &&
          !editor &&
          !deleting &&
          !drag &&
          !model.help
        ) {
          return $.evolve({
            pending: false,
            editor: finished.draft,
            selected: finished.draft.id,
            saveError: true,
          }).emit(Focus.Title({ value: finished.draft.title }));
        }

        return $.evolve({ pending: false, failures: [...failures, finished] });
      }

      const save = (payload: typeof Change.Type) => {
        const write = { payload, draft: editor };
        const writes = pending ? ([...pending.writes, write] as const) : ([write] as const);

        const next = $.evolve({
          pending: { rows: apply(rows, payload, -writes.length), writes },
          selected: payload._tag === "Delete" || payload._tag === "Create" ? null : payload.id,
          drag: null,
          editor: null,
          picker: null,
          deleting: false,
          saveError: false,
        }).emit(Focus.Workspace());

        return pending ? next : next.run(Write.set(payload));
      };

      const move = (id: number, stage: Task["stage"], beforeId: number | null = null) =>
        save({
          _tag: "Move",
          id,
          stage,
          beforeId: beforeId !== null && beforeId < 0 ? null : beforeId,
        });

      if (message._tag === "Press") {
        if (message.id < 0 || editor || deleting || model.help || model.list) return model;
        const { id, start, offset, width } = message;
        return $.evolve({ drag: { id, start, offset, width, position: null, over: null } });
      }

      if (message._tag === "Drag") {
        if (!drag) return model;

        const { position, over } = message;

        // Allow a little pointer movement during ordinary clicks.
        if (!drag.position && Math.hypot(position.x - drag.start.x, position.y - drag.start.y) < 5)
          return model;

        const next = $.evolve({ drag: { ...drag, position, over } });

        return drag.position ? next : next.emit(Focus.Workspace());
      }

      if (message._tag === "Drop") {
        if (!drag) return model;

        const { target } = message;
        const task = rows.find((row) => row.id === drag.id && matches(row, model.filter));
        const cancel = () => $.evolve({ drag: null }).emit(Focus.Workspace());

        if (!task || !target || target.beforeId === task.id) return cancel();

        if (task.stage === target.stage) {
          if (model.byPriority) return cancel();

          const column = rows.filter(
            (row) => row.stage === task.stage && matches(row, model.filter),
          );
          const next = column[column.indexOf(task) + 1];

          if ((next?.id ?? null) === target.beforeId) return cancel();
        }

        return move(task.id, target.stage, model.byPriority ? null : target.beforeId);
      }

      if (
        message._tag === "CancelDrag" ||
        (drag && message._tag === "Key" && message.key === "escape")
      ) {
        return drag ? $.evolve({ drag: null }).emit(Focus.Workspace()) : model;
      }

      if (drag && message._tag === "Key") return model;

      if (message._tag === "Key") {
        const key = message.key;

        if (key === "escape" && model.picker)
          return $.evolve({ picker: null }).emit(Focus.Title({}));

        if (key === "escape") message = Message.Cancel();
        else if (model.help) {
          if (key === "?" || key === "shift-/") message = Message.Help();
          else return model;
        } else if (deleting && key === "enter") message = Message.Delete();
        else if (editor || deleting) return model;
        else if (key === "?" || key === "shift-/") message = Message.Help();
        else if (key === "r" || key === "cmd-r" || key === "ctrl-r") message = Message.Reload();
        else if (key === "[") message = Message.Sidebar();
        else if (key === "p") message = Message.Sort();
        else if (key === "v") message = Message.Layout({ list: !model.list });
        else if (key === "c" || key === "cmd-n" || key === "ctrl-n")
          message = Message.New({ stage: "Backlog" });
        else if (["up", "down", "left", "right", "j", "k"].includes(key)) {
          return $.evolve({
            selected:
              neighbour(
                visibleIssues(rows, model).filter((task) => task.id > 0),
                selected,
                key,
              )?.id ?? null,
          });
        } else if (selected && (key === "enter" || key === "e"))
          message = Message.Edit({ id: selected.id });
        else if (selected && (key === "backspace" || key === "delete")) message = Message.Delete();
        else if (selected && ["1", "2", "3"].includes(key))
          message = Message.Stage({ stage: stages[Number(key) - 1]! });
        else return model;
      }

      switch (message._tag) {
        // Layout changes can remove the focused button along with its
        // subtree. Return the keyboard to the persistent workspace.
        case "Dismiss":
          return $.evolve({ failures: failures.slice(1) }).emit(Focus.Workspace());
        case "Review": {
          const draft = failures[0]?.draft;
          if (!draft || editor || deleting) return model;

          return $.evolve({
            failures: failures.slice(1),
            editor: draft,
            selected: draft.id,
            saveError: false,
          }).emit(Focus.Title({ value: draft.title }));
        }
        case "Reload":
          if (pending) return model;
          return $.run(Tasks.refresh()).emit(Focus.Workspace());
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
        case "Cancel":
          if (model.help) return $.evolve({ help: false }).emit(Focus.Workspace());

          if (deleting)
            return $.evolve({ deleting: false }).emit(
              editor ? Focus.Title({ value: editor.title }) : Focus.Workspace(),
            );

          return $.evolve({
            editor: null,
            picker: null,
            saveError: false,
            selected: editor?.id ?? null,
          }).emit(Focus.Workspace());
        case "New":
          if (editor || result._tag !== "Success") return model;

          return $.evolve({
            editor: {
              id: null,
              stage: model.filter === "Completed" ? "Done" : message.stage,
              title: "",
              label: isView(model.filter) ? "Feature" : model.filter,
              priority: "Medium",
            },
            selected: null,
          }).emit(Focus.Title({ value: "" }));
        case "Edit": {
          if (drag?.position) return $.evolve({ drag: null }).emit(Focus.Workspace());

          const task = rows.find((row) => row.id === message.id);

          if (editor || !task || task.id < 0) return model;

          const { position: _position, ...draft } = task;

          return $.evolve({ drag: null, selected: task.id, editor: draft }).emit(
            Focus.Title({ value: task.title }),
          );
        }
        case "Draft":
          return editor ? $.evolve({ editor: { ...editor, title: message.title } }) : model;
        case "Pick":
          return editor
            ? $.evolve({ picker: model.picker === message.field ? null : message.field }).emit(
                Focus.Title({}),
              )
            : model;
        case "Label":
          return editor
            ? $.evolve({ editor: { ...editor, label: message.label }, picker: null }).emit(
                Focus.Title({}),
              )
            : model;
        case "Priority":
          return editor
            ? $.evolve({ editor: { ...editor, priority: message.priority }, picker: null }).emit(
                Focus.Title({}),
              )
            : model;
        case "Stage":
          if (editor)
            return $.evolve({ editor: { ...editor, stage: message.stage }, picker: null }).emit(
              Focus.Title({}),
            );

          if (!selected || selected.stage === message.stage) return model;
          return move(selected.id, message.stage);
        case "Delete":
          if (!selected) return model;
          if (!deleting) return $.evolve({ deleting: true, picker: null }).emit(Focus.Workspace());
          return save({ _tag: "Delete", id: selected.id });
        case "Submit": {
          if (!editor || deleting || !valid(editor.title)) return model;

          const { id, ...fields } = editor;
          const title = fields.title.trim();

          return save(
            id === null
              ? { _tag: "Create", ...fields, title }
              : { _tag: "Update", ...fields, id, title },
          );
        }
      }
    },
    view: (h, model) =>
      renderBoard(
        h,
        model,
        model.pending ? AsyncResult.success(model.pending.rows) : h.reads.tasks,
        h.reads.favorite,
      ),
  });
}

export const Board = makeBoard(listTasks);
