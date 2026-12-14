import type { Gpui } from "effect-gpui";
import type { Task } from "../rpc.ts";
import type { Icon } from "./icons.ts";

type Color = `#${string}`;
export const chrome = "#0B0B0D";
export const surface = "#131315";
export const panel = "#1B1B1D";
export const hairline = 0.5;
export const divider = "#FFFFFF06";
export const edge = "#FFFFFF0A";
export const dialogEdge = "#FFFFFF12";
export const ink = "#F2F2F4";
export const dim = "#A2A2A7";
export const faint = "#909096";
export const violet = "#A6ACFB";
export const gold = "#E8B800";
export const status = { Backlog: "#B5B5BB", Active: "#FFCD00", Done: "#6974E9" } as const;

export const dots = {
  Feature: "#AB91EE",
  Improvement: "#67A5E8",
  Design: "#EB92BE",
  Bug: "#E76C67",
} as const;

export const family =
  globalThis.process?.platform === "linux"
    ? "Inter"
    : globalThis.process?.platform === "win32"
      ? "Segoe UI"
      : ".SystemUIFont";

export const type = {
  caption: { text_size: 13, line_height: "17px", font_weight: 400 },
  body: { text_size: 14, line_height: "18px", font_weight: 400 },
  title: { text_size: 14, line_height: "18px", font_weight: 450 },
  heading: { text_size: 14, line_height: "19px", font_weight: 500 },
} as const;

export const code = (id: number) => (id < 0 ? "Creating…" : `ENG-${id}`);

export const hover = (el: { bg(color: string): void }) => {
  el.bg("#232326");
};

export const focused = (el: { bg(color: string): void }) => {
  el.bg("#383750");
};

const primaryHover = (el: { bg(color: string): void }) => {
  el.bg("#776FEC");
};

export function icon<Msg>(h: Gpui.H<Msg>, name: Icon, color: Color = dim, size = 16) {
  return h.el(name).prop("style", { size, text_color: color, flex_none: true });
}

export function label<Msg>(h: Gpui.H<Msg>, name: Task["label"]) {
  return h.row
    .style({ items_center: true, gap: 5, ...type.caption, text_color: "#C2C2C9" })
    .children(h.div.style({ size: 6, rounded: 3, bg: dots[name] }), name);
}

export function priority<Msg>(h: Gpui.H<Msg>, value: Task["priority"]) {
  return icon(h, value, value === "Urgent" ? "#FA9161" : dim, 15);
}

export function cap<Msg>(h: Gpui.H<Msg>, key: string) {
  return h.div
    .style({
      px: 5,
      py: 1,
      border: hairline,
      rounded: 4,
      border_color: dialogEdge,
      text_size: 11,
      text_color: "#B6B7C1",
    })
    .children(key);
}

export function control<Msg>(
  h: Gpui.H<Msg>,
  name: string,
  message: NoInfer<Msg>,
  disabled = false,
) {
  return h.button
    .attr("accessibility_label", name)
    .prop("disabled", disabled)
    .prop("tab_stop", !disabled)
    .prop("focus", focused)
    .prop("hover", hover)
    .on("click", message)
    .style({
      h: 27,
      px: 8,
      gap: 6,
      items_center: true,
      justify_center: true,
      rounded: 6,
      ...type.caption,
      text_color: "#C9C9D0",
      cursor_pointer: !disabled,
      opacity: disabled ? 0.45 : 1,
    });
}

export function primary<Msg>(
  h: Gpui.H<Msg>,
  name: string,
  message: NoInfer<Msg>,
  disabled: boolean,
) {
  return control(h, name, message, disabled).prop("hover", primaryHover).style({
    bg: "#665ED9",
    text_color: "#FFFFFF",
    px: 10,
    font_weight: 500,
    border: hairline,
    border_color: "#746DE0",
  });
}

export const stageName = { Backlog: "Backlog", Active: "In Progress", Done: "Done" } as const;

export function dialog<Msg>(h: Gpui.H<Msg>, width: number) {
  return h.column.style({
    w: "94%",
    max_w: width,
    bg: panel,
    border: hairline,
    border_color: dialogEdge,
    rounded: 12,
    shadow_lg: true,
  });
}

export function tool<Msg>(
  h: Gpui.H<Msg>,
  name: string,
  glyph: Icon,
  message: NoInfer<Msg>,
  disabled: boolean,
  color: Color = dim,
) {
  return control(h, name, message, disabled)
    .prop("tooltip", name)
    .style({ size: 30, h: 30, px: 0, rounded: 15 })
    .children(icon(h, glyph, color));
}

export function backdrop<Msg>(h: Gpui.H<Msg>) {
  return h.column.style({
    absolute: true,
    inset_0: true,
    bg: "#05050899",
    items_center: true,
    justify_center: true,
    pb: 54,
  });
}
