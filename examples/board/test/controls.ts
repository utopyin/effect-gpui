import assert from "node:assert/strict";
import type { AtomRegistry } from "effect/reactivity";
import { GpuiHost } from "effect-gpui";
import type { Focus } from "../client/model.ts";
import type { Board } from "../client/view.ts";
import type { Task } from "../rpc.ts";

export function mountBoard(
  board: typeof Board,
  focus: (target: typeof Focus.Type) => void,
  restored?: AtomRegistry.AtomRegistry,
) {
  return GpuiHost.mount(board, {}, { registry: restored, onCommit: () => {}, onEmit: focus });
}

export function find(
  node: GpuiHost.Node,
  matches: (node: GpuiHost.Node) => boolean,
): GpuiHost.Node | undefined {
  if (matches(node)) return node;

  for (const child of node.children) {
    const result = find(child, matches);
    if (result) return result;
  }
}

export function button(node: GpuiHost.Node, label: string) {
  const control = find(node, (n) => n.attrs.get("accessibility_label") === label);
  assert(control?.events, `Missing ${label} button`);
  return control;
}

export function click(node: GpuiHost.Node, label: string) {
  const control = button(node, label);

  assert.equal(control.props.disabled, false, `${label} is disabled`);
  const events = control.events!;
  events.dispatch("click", events.handlers.click, { click_count: 1 });
}

export function press(container: GpuiHost.Node, id: number) {
  const events = button(container, `Edit ENG-${id}`).events!;
  assert(events.handlers.mouse_down);

  events.dispatch("mouse_down", events.handlers.mouse_down, {
    position: { x: 100, y: 120 },
    local_position: { x: 5, y: 8 },
    bounds: { width: 250 },
  });
}

export function pointer(
  container: GpuiHost.Node,
  event: "mouse_move" | "mouse_up",
  stage: Task["stage"],
  beforeId: number | null,
  position = { x: 390, y: 122 },
) {
  const label = beforeId === null ? `New issue in ${stage}` : `Edit ENG-${beforeId}`;
  let area = button(container, label).parent;

  while (area && !area.events?.handlers[event]) area = area.parent;
  assert(area?.events, `Missing ${event} on ${label}`);
  const { handlers, dispatch } = area.events;
  dispatch(event, handlers[event], {
    position,
    local_position: { x: 0, y: 1 },
    bounds: { height: 80 },
  });
}
