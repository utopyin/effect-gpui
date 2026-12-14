import type { Gpui } from "effect-gpui";
import { stages, type Task } from "../rpc.ts";
import { Message, matches, visibleIssues, type State } from "./model.ts";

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

const navigation = ["up", "down", "left", "right", "j", "k"];

/**
 * The keys the workspace takes. Every other key reaches the focused control.
 * While the editor is open it takes only Escape, and Enter while the
 * workspace itself has the keyboard, as it does under a delete confirmation.
 */
export function workspaceKeys(editing: boolean): Gpui.KeyFilter {
  const keys = editing
    ? ["escape", "enter"]
    : [
        ...navigation,
        "?",
        "shift-/",
        "escape",
        "r",
        "cmd-r",
        "ctrl-r",
        "[",
        "p",
        "v",
        "c",
        "cmd-n",
        "ctrl-n",
        "enter",
        "e",
        "backspace",
        "delete",
        "1",
        "2",
        "3",
      ];

  // A tab-focused button owns Enter.
  return { keys: [...keys, "f11"], own: ["enter"], held: navigation };
}

// Map keyboard and pointer actions to the same board messages.
export function shortcut(key: string, model: State, rows: ReadonlyArray<Task>) {
  if (key === "?" || key === "shift-/" || (model.help && key === "escape")) return Message.Help();
  if (model.help) return;
  if (key === "escape") return Message.Select({ id: null });
  if (key === "r" || key === "cmd-r" || key === "ctrl-r") return Message.Reload();
  if (key === "[") return Message.Sidebar();
  if (key === "p") return Message.Sort();
  if (key === "v") return Message.Layout({ list: !model.list });
  if (key === "c" || key === "cmd-n" || key === "ctrl-n") return Message.New({ stage: "Backlog" });

  const selected = rows.find((row) => row.id === model.selected && matches(row, model.filter));

  if (navigation.includes(key)) {
    const visible = visibleIssues(rows, model).filter((task) => task.id > 0);
    return Message.Select({ id: neighbour(visible, selected, key)?.id ?? null });
  }

  if (!selected) return;

  const { id } = selected;

  if (key === "enter" || key === "e") return Message.Edit({ id });
  if (key === "backspace" || key === "delete") return Message.RequestDelete({ id });

  if (["1", "2", "3"].includes(key)) {
    const stage = stages[Number(key) - 1]!;
    if (stage !== selected.stage) return Message.Move({ id, stage, beforeId: null });
  }
}
