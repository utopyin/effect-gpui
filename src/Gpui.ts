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
  /** GPUI's key name, such as `"a"`, `"enter"` or `"up"`. */
  readonly key: string;
  /** The key with its modifiers, such as `"shift-tab"` or `"cmd-k"`. */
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
type Color = `#${string}`;

/** Mouse pointer shape, independent of the text insertion caret. */
export type Cursor =
  | "default"
  | "text"
  | "crosshair"
  | "grabbing"
  | "grab"
  | "pointer"
  | "resize-w"
  | "resize-e"
  | "resize-ew"
  | "resize-n"
  | "resize-s"
  | "resize-ns"
  | "resize-nwse"
  | "resize-nesw"
  | "resize-col"
  | "resize-row"
  | "vertical-text"
  | "not-allowed"
  | "alias"
  | "copy"
  | "context-menu";

/** A two-stop linear gradient, for `bg`. */
export interface Gradient {
  /** Degrees. 180 runs top to bottom. */
  readonly angle?: number;
  readonly stops: readonly [readonly [Color, number], readonly [Color, number]];
}

/**
 * GPUI style methods by name. A number is pixels; strings take `px`, `rem` or
 * `%`. A `true` flag calls a method that takes no argument.
 */
export type Style = Readonly<
  Partial<
    Record<
      | "w"
      | "h"
      | "size"
      | "min_w"
      | "min_h"
      | "max_w"
      | "max_h"
      | "m"
      | "mx"
      | "my"
      | "mt"
      | "mr"
      | "mb"
      | "ml"
      | "top"
      | "right"
      | "bottom"
      | "left",
      Length | "auto"
    > &
      Record<"p" | "px" | "py" | "pt" | "pr" | "pb" | "pl" | "gap" | "gap_x" | "gap_y", Length> &
      Record<
        "rounded" | "text_size" | "border" | "border_t" | "border_r" | "border_b" | "border_l",
        Absolute
      > &
      Record<"line_height", Length> &
      Record<"text_color" | "border_color", Color> & { bg: Color | Gradient } & Record<
        | "size_full"
        | "w_full"
        | "h_full"
        | "absolute"
        | "relative"
        | "inset_0"
        | "flex"
        | "flex_row"
        | "flex_col"
        | "flex_1"
        | "flex_none"
        | "flex_grow"
        | "flex_shrink_0"
        | "flex_wrap"
        | "items_start"
        | "items_end"
        | "items_center"
        | "items_stretch"
        | "justify_start"
        | "justify_end"
        | "justify_center"
        | "justify_between"
        | "justify_around"
        | "overflow_hidden"
        | "overflow_x_hidden"
        | "overflow_y_hidden"
        | "overflow_x_scroll"
        | "overflow_y_scroll"
        | "rounded_full"
        | "shadow_xs"
        | "shadow_sm"
        | "shadow_md"
        | "shadow_lg"
        | "font_medium"
        | "font_semibold"
        | "font_bold"
        | "text_xs"
        | "text_sm"
        | "text_base"
        | "text_lg"
        | "text_xl"
        | "text_2xl"
        | "text_center"
        | "italic"
        | "underline"
        | "truncate"
        | "whitespace_normal"
        | "whitespace_nowrap",
        boolean
      > & { cursor: Cursor; opacity: number; font_family: string; font_weight: number }
  >
>;

/** Which keystrokes a `key_down` or `key_up` handler takes. The rest propagate. */
export interface KeyFilter {
  /** Keys or keystrokes to take, such as `"escape"` or `"shift-tab"`. Every one when absent. */
  readonly keys?: ReadonlyArray<string>;
  /** Keys taken only while this element itself has the keyboard, not a descendant. */
  readonly own?: ReadonlyArray<string>;
  /** Keys still taken while they repeat. Every one when absent. */
  readonly held?: ReadonlyArray<string>;
}

type Control = "checkbox" | "switch" | "radio" | "toggle";
type Leaf = "svg" | "img";
export type Tag = "div" | "row" | "column" | "button" | "link" | "input" | Control | Leaf;

interface InputEvents {
  /** The input's text after an edit. */
  change: string;
  /** Enter. */
  submit: null;
  focus: null;
  blur: null;
}

type Handlers<TagName> = TagName extends "input"
  ? InputEvents
  : Events & (TagName extends Control ? { change: boolean } : {});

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

  /** Styles applied while the pointer is over the element. */
  hover(style: Style): this {
    return this.prop("hover_style", { ...(this.elementProps.hover_style as Style), ...style });
  }

  /** Styles applied while the element is pressed. */
  active(style: Style): this {
    return this.prop("active_style", { ...(this.elementProps.active_style as Style), ...style });
  }

  /** Styles applied while the element has the keyboard. */
  focusStyle(style: Style): this {
    return this.prop("focus_style", { ...(this.elementProps.focus_style as Style), ...style });
  }

  /** Gives the element the keyboard each time `focused` turns `true`. */
  focused(focused: boolean): this {
    return this.prop("focused", focused);
  }

  /** Whether Tab stops on the element. */
  tabStop(tabStop: boolean): this {
    return this.prop("tab_stop", tabStop);
  }

  /** The keystrokes this element's key handlers take. The rest propagate. */
  keys(filter: KeyFilter): this {
    return this.prop("key_filter", filter);
  }

  disabled(disabled: boolean): this {
    return this.prop("disabled", disabled);
  }

  tooltip(text: string): this {
    return this.prop("tooltip", text);
  }

  /** The name assistive technology reads. */
  label(label: string): this {
    return this.attr("accessibility_label", label);
  }

  /** Use a plain element as the native window's draggable title bar. */
  dragRegion(this: T extends "div" | "row" | "column" ? this : never): this {
    return this.prop("window_control_area", "drag");
  }

  /** A stable native id, which also names the node in `check --print-tree`. */
  id(id: string): this {
    return this.attr("id", id);
  }

  /** A checkbox, switch, radio or toggle's state. The Model controls it. */
  checked(this: T extends Control ? this : never, checked: boolean): this {
    return this.prop("checked", checked);
  }

  /** An input's text. The Model controls it. */
  value(this: T extends "input" ? this : never, value: string): this {
    return this.prop("value", value);
  }

  /** Insertion caret color. Defaults to the input's effective text color. */
  caretColor(this: T extends "input" ? this : never, color: Color): this {
    return this.prop("caret_color", color);
  }

  placeholder(this: T extends "input" ? this : never, placeholder: string): this {
    return this.prop("placeholder", placeholder);
  }

  /** An SVG asset's path, relative to the app folder: `icons/plus.svg`. */
  path(this: T extends "svg" ? this : never, path: string): this {
    return this.prop("path", path);
  }

  /** An app asset path, URL, or base64 PNG data URI. */
  src(this: T extends "img" ? this : never, src: string): this {
    return this.prop("src", src);
  }

  href(this: T extends "link" ? this : never, href: string): this {
    return this.prop("href", href);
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
  input: tag("input"),
  checkbox: tag("checkbox"),
  switch: tag("switch"),
  radio: tag("radio"),
  toggle: tag("toggle"),
  svg: tag("svg"),
  img: tag("img"),
};
export type Tags<Msg> = { readonly [T in Tag]: View.Shorthand<Element<Msg, never, T>> };

export interface Elements extends View.Elements {
  readonly Tags: Tags<this["Msg"]>;
  readonly Host: Host;
}

export const vocabulary: View.Vocabulary<Elements> = { name: "Gpui", tags };
export const component: Component.Define<Elements> = Component.withElements(vocabulary);
export type H<Msg> = View.WithTags<Msg, unknown, Elements>;
