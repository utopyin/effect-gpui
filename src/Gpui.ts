import { Context } from "effect";
import { Component, View } from "effect/ui";
import type { Node } from "./GpuiHost.ts";

/** Marker supplied by the GPUI renderer. */
export class Host extends Context.Service<Host, { readonly container: Node }>()(
  "effect-gpui/Host",
) {}

export interface Modifiers {
  readonly shift: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly platform: boolean;
  readonly function: boolean;
}

export interface ClickEvent {
  readonly click_count: number;
  readonly modifiers: Modifiers;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface MouseMoveEvent {
  readonly position: Point;
  readonly local_position: Point;
  readonly bounds: Point & { readonly width: number; readonly height: number };
  readonly modifiers: Modifiers;
}

export interface MouseButtonEvent extends ClickEvent {
  readonly button: "left" | "middle" | "right";
  readonly position: Point;
  readonly local_position?: Point;
  readonly bounds?: MouseMoveEvent["bounds"];
}

export interface KeyEvent {
  readonly key: string;
  readonly keystroke: string;
  readonly key_char?: string;
  readonly modifiers: Modifiers;
  readonly is_held?: boolean;
}

interface Events {
  click: ClickEvent;
  mouse_down: MouseButtonEvent;
  mouse_move: MouseMoveEvent;
  mouse_up: MouseButtonEvent;
  hover: boolean;
  key_down: KeyEvent;
  key_up: KeyEvent;
}

type Absolute = number | `${number}px` | `${number}rem`;
type Length = Absolute | `${number}%`;

/** Common GPUI style methods. Use prop for other native methods. */
export type Style = Readonly<
  Partial<
    Record<"w" | "max_w" | "min_w" | "min_h" | "h" | "size" | "m" | "mx" | "my", Length | "auto"> &
      Record<
        "p" | "px" | "py" | "pt" | "pr" | "pb" | "pl" | "gap" | "gap_x" | "gap_y" | "left" | "top",
        Length
      > &
      Record<
        "rounded" | "text_size" | "line_height" | "border" | "border_b" | "border_t",
        Absolute
      > &
      Record<"bg" | "text_color" | "border_color", `#${string}`> &
      Record<
        | "size_full"
        | "absolute"
        | "inset_0"
        | "overflow_hidden"
        | "shadow_lg"
        | "shadow_xs"
        | "w_full"
        | "h_full"
        | "flex_1"
        | "flex_none"
        | "items_stretch"
        | "overflow_y_scroll"
        | "overflow_x_scroll"
        | "whitespace_normal"
        | "flex_wrap"
        | "items_center"
        | "justify_center"
        | "justify_between"
        | "font_bold"
        | "font_medium"
        | "font_semibold"
        | "text_sm"
        | "text_xl"
        | "cursor_pointer"
        | "cursor_grab"
        | "cursor_grabbing",
        boolean
      > & { opacity: number; font_family: string; font_weight: number }
  >
>;

type Control = "checkbox" | "switch" | "radio" | "toggle";
export type Tag = "div" | "row" | "column" | "button" | "link" | Control;
type Handlers<TagName> = Events & (TagName extends Control ? { change: boolean } : {});

export class Element<Msg, R, T extends Tag> extends View.ContainerBuilder<
  Msg,
  R,
  Handlers<T>,
  Node,
  T
> {
  declare readonly "~With"?: Element<Msg, R | this["~Add"], T>;

  style(style: Style): this {
    return this.prop("style", { ...(this.elementProps.style as Style), ...style });
  }

  /** Use a plain element as the native window's draggable title bar. */
  dragRegion(this: T extends "div" | "row" | "column" ? this : never): this {
    return this.prop("window_control_area", "drag");
  }

  id(id: string): this {
    return this.attr("id", id);
  }
}

function tag<T extends Tag>(name: T) {
  return View.shorthand(new Element<unknown, never, T>(name));
}

export const tags = {
  div: tag("div"),
  row: tag("row"),
  column: tag("column"),
  button: tag("button"),
  link: tag("link"),
  checkbox: tag("checkbox"),
  switch: tag("switch"),
  radio: tag("radio"),
  toggle: tag("toggle"),
};
export type Tags<Msg> = { readonly [T in Tag]: View.Shorthand<Element<Msg, never, T>> };

export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>;
  readonly Host: Host;
}

export const vocabulary: View.Vocabulary<Elements> = { name: "Gpui", tags };
export const component: Component.Define<Elements> = Component.withElements(vocabulary);
export type H<Msg> = View.WithTags<Msg, unknown, Elements>;
