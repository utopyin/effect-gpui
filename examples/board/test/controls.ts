import assert from "node:assert/strict";
import type { GpuiHost } from "effect-gpui";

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
