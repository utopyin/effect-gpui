//! `.style({...})`: GPUI style methods by name, applied to any `Styled`.
//!
//! The keys mirror GPUI's own method names, so `{ px: 16, items_center: true }`
//! reads as `.px(px(16.)).items_center()`. A `true` flag calls a method with
//! no argument and `false` skips it. Lengths are numbers in pixels, or strings
//! such as `"50%"`, `"2rem"` and `"auto"`.

use std::{cell::RefCell, collections::HashSet};

use gpui_kit::{
    AbsoluteLength, BoxShadow, CursorStyle, DefiniteLength, FontWeight, Hsla, Length, Rgba,
    StyleRefinement, Styled, linear_color_stop, linear_gradient, point, px, relative, rems,
};
use serde_json::{Map, Value};

pub fn apply<S: Styled>(mut element: S, style: &Map<String, Value>) -> S {
    for (key, value) in style {
        if value.is_null() || value == &Value::Bool(false) {
            continue;
        }
        if key.starts_with("cursor_") && style.get("cursor").and_then(cursor).is_some() {
            continue;
        }
        element = apply_one(element, key, value);
    }
    element
}

/// The same keys as a refinement, for `hover`, `active` and `focus` states.
pub fn refinement(style: &Map<String, Value>) -> impl FnOnce(StyleRefinement) -> StyleRefinement {
    let style = style.clone();
    move |refinement| apply(refinement, &style)
}

fn cursor(value: &Value) -> Option<CursorStyle> {
    Some(match value.as_str()? {
        "default" => CursorStyle::Arrow,
        "text" => CursorStyle::IBeam,
        "crosshair" => CursorStyle::Crosshair,
        "grabbing" => CursorStyle::ClosedHand,
        "grab" => CursorStyle::OpenHand,
        "pointer" => CursorStyle::PointingHand,
        "resize-w" => CursorStyle::ResizeLeft,
        "resize-e" => CursorStyle::ResizeRight,
        "resize-ew" => CursorStyle::ResizeLeftRight,
        "resize-n" => CursorStyle::ResizeUp,
        "resize-s" => CursorStyle::ResizeDown,
        "resize-ns" => CursorStyle::ResizeUpDown,
        "resize-nwse" => CursorStyle::ResizeUpLeftDownRight,
        "resize-nesw" => CursorStyle::ResizeUpRightDownLeft,
        "resize-col" => CursorStyle::ResizeColumn,
        "resize-row" => CursorStyle::ResizeRow,
        "vertical-text" => CursorStyle::IBeamCursorForVerticalLayout,
        "not-allowed" => CursorStyle::OperationNotAllowed,
        "alias" => CursorStyle::DragLink,
        "copy" => CursorStyle::DragCopy,
        "context-menu" => CursorStyle::ContextualMenu,
        _ => return None,
    })
}

fn apply_one<S: Styled>(element: S, key: &str, value: &Value) -> S {
    let flag = value == &Value::Bool(true);
    match key {
        // Size
        "w" => with(element, length(value), |e, v| e.w(v)),
        "h" => with(element, length(value), |e, v| e.h(v)),
        "size" => with(element, length(value), |e, v| e.size(v)),
        "min_w" => with(element, length(value), |e, v| e.min_w(v)),
        "min_h" => with(element, length(value), |e, v| e.min_h(v)),
        "max_w" => with(element, length(value), |e, v| e.max_w(v)),
        "max_h" => with(element, length(value), |e, v| e.max_h(v)),
        "size_full" if flag => element.size_full(),
        "w_full" if flag => element.w_full(),
        "h_full" if flag => element.h_full(),

        // Spacing
        "m" => with(element, length(value), |e, v| e.m(v)),
        "mx" => with(element, length(value), |e, v| e.mx(v)),
        "my" => with(element, length(value), |e, v| e.my(v)),
        "mt" => with(element, length(value), |e, v| e.mt(v)),
        "mr" => with(element, length(value), |e, v| e.mr(v)),
        "mb" => with(element, length(value), |e, v| e.mb(v)),
        "ml" => with(element, length(value), |e, v| e.ml(v)),
        "p" => with(element, definite(value), |e, v| e.p(v)),
        "px" => with(element, definite(value), |e, v| e.px(v)),
        "py" => with(element, definite(value), |e, v| e.py(v)),
        "pt" => with(element, definite(value), |e, v| e.pt(v)),
        "pr" => with(element, definite(value), |e, v| e.pr(v)),
        "pb" => with(element, definite(value), |e, v| e.pb(v)),
        "pl" => with(element, definite(value), |e, v| e.pl(v)),
        "gap" => with(element, definite(value), |e, v| e.gap(v)),
        "gap_x" => with(element, definite(value), |e, v| e.gap_x(v)),
        "gap_y" => with(element, definite(value), |e, v| e.gap_y(v)),

        // Position
        "absolute" if flag => element.absolute(),
        "relative" if flag => element.relative(),
        "inset_0" if flag => element.inset_0(),
        "top" => with(element, length(value), |e, v| e.top(v)),
        "right" => with(element, length(value), |e, v| e.right(v)),
        "bottom" => with(element, length(value), |e, v| e.bottom(v)),
        "left" => with(element, length(value), |e, v| e.left(v)),

        // Layout
        "flex" if flag => element.flex(),
        "flex_row" if flag => element.flex_row(),
        "flex_col" if flag => element.flex_col(),
        "flex_1" if flag => element.flex_1(),
        "flex_none" if flag => element.flex_none(),
        "flex_grow" if flag => element.flex_grow(1.),
        "flex_shrink_0" if flag => element.flex_shrink_0(),
        "flex_wrap" if flag => element.flex_wrap(),
        "items_start" if flag => element.items_start(),
        "items_end" if flag => element.items_end(),
        "items_center" if flag => element.items_center(),
        "items_stretch" if flag => element.items_stretch(),
        "justify_start" if flag => element.justify_start(),
        "justify_end" if flag => element.justify_end(),
        "justify_center" if flag => element.justify_center(),
        "justify_between" if flag => element.justify_between(),
        "justify_around" if flag => element.justify_around(),
        "overflow_hidden" if flag => element.overflow_hidden(),
        "overflow_x_hidden" if flag => element.overflow_x_hidden(),
        "overflow_y_hidden" if flag => element.overflow_y_hidden(),
        // Scrolling needs a stateful element; the view gives every node an id.
        "overflow_y_scroll" if flag => {
            let mut element = element;
            element.style().overflow.y = Some(gpui_kit::Overflow::Scroll);
            element
        }
        "overflow_x_scroll" if flag => {
            let mut element = element;
            element.style().overflow.x = Some(gpui_kit::Overflow::Scroll);
            element
        }

        // Borders and corners
        "rounded" => with(element, absolute(value), |e, v| e.rounded(v)),
        "rounded_full" if flag => element.rounded_full(),
        "border" => with(element, absolute(value), |mut e, v| {
            e.style().border_widths.top = Some(v);
            e.style().border_widths.right = Some(v);
            e.style().border_widths.bottom = Some(v);
            e.style().border_widths.left = Some(v);
            e
        }),
        "border_t" => with(element, absolute(value), |mut e, v| {
            e.style().border_widths.top = Some(v);
            e
        }),
        "border_r" => with(element, absolute(value), |mut e, v| {
            e.style().border_widths.right = Some(v);
            e
        }),
        "border_b" => with(element, absolute(value), |mut e, v| {
            e.style().border_widths.bottom = Some(v);
            e
        }),
        "border_l" => with(element, absolute(value), |mut e, v| {
            e.style().border_widths.left = Some(v);
            e
        }),
        "border_color" => with(element, color(value), |e, v| e.border_color(v)),

        // Paint
        "bg" => match gradient(value) {
            Some(background) => element.bg(background),
            None => with(element, color(value), |e, v| e.bg(v)),
        },
        "opacity" => with(element, value.as_f64(), |e, v| e.opacity(v as f32)),
        "shadow_xs" | "shadow_sm" if flag => element.shadow(vec![shadow(1., 2., 0.05)]),
        "shadow_md" if flag => element.shadow(vec![shadow(4., 6., 0.1)]),
        "shadow_lg" if flag => element.shadow(vec![shadow(10., 15., 0.1), shadow(4., 6., 0.1)]),

        // Text
        "text_color" => with(element, color(value), |e, v| e.text_color(v)),
        "text_size" => with(element, absolute(value), |e, v| e.text_size(v)),
        "line_height" => with(element, definite(value), |e, v| e.line_height(v)),
        "font_family" => with(element, value.as_str(), |e, v| e.font_family(v.to_string())),
        "font_weight" => with(element, value.as_f64(), |e, v| e.font_weight(FontWeight(v as f32))),
        "font_medium" if flag => element.font_weight(FontWeight::MEDIUM),
        "font_semibold" if flag => element.font_weight(FontWeight::SEMIBOLD),
        "font_bold" if flag => element.font_weight(FontWeight::BOLD),
        "text_xs" if flag => element.text_xs(),
        "text_sm" if flag => element.text_sm(),
        "text_base" if flag => element.text_base(),
        "text_lg" if flag => element.text_lg(),
        "text_xl" if flag => element.text_xl(),
        "text_2xl" if flag => element.text_2xl(),
        "text_center" if flag => element.text_center(),
        "italic" if flag => element.italic(),
        "underline" if flag => element.underline(),
        "truncate" if flag => element.truncate(),
        "whitespace_normal" if flag => element.whitespace_normal(),
        "whitespace_nowrap" if flag => element.whitespace_nowrap(),

        "cursor" => with(element, cursor(value), |e, v| e.cursor(v)),
        // Older app bundles used separate flags.
        "cursor_pointer" if flag => element.cursor(CursorStyle::PointingHand),
        "cursor_default" if flag => element.cursor(CursorStyle::Arrow),
        "cursor_text" if flag => element.cursor(CursorStyle::IBeam),
        "cursor_grab" if flag => element.cursor(CursorStyle::OpenHand),
        "cursor_grabbing" if flag => element.cursor(CursorStyle::ClosedHand),

        _ => {
            unknown(key);
            element
        }
    }
}

fn with<S, V>(element: S, value: Option<V>, f: impl FnOnce(S, V) -> S) -> S {
    match value {
        Some(value) => f(element, value),
        None => element,
    }
}

fn unknown(key: &str) {
    thread_local! {
        static WARNED: RefCell<HashSet<String>> = RefCell::new(HashSet::new());
    }
    WARNED.with(|warned| {
        if warned.borrow_mut().insert(key.to_string()) {
            eprintln!("[effect-gpui] Unknown style `{key}`, skipped");
        }
    });
}

fn shadow(blur: f32, y: f32, alpha: f32) -> BoxShadow {
    BoxShadow {
        color: Hsla {
            h: 0.,
            s: 0.,
            l: 0.,
            a: alpha * 3.,
        },
        offset: point(px(0.), px(y)),
        blur_radius: px(blur),
        spread_radius: px(0.),
        inset: false,
    }
}

/// Pixels as a number, or `"12px"`, `"1.5rem"`, `"50%"`, `"auto"`.
pub fn length(value: &Value) -> Option<Length> {
    if value.as_str() == Some("auto") {
        return Some(Length::Auto);
    }
    definite(value).map(Length::Definite)
}

pub fn definite(value: &Value) -> Option<DefiniteLength> {
    if let Some(n) = value.as_f64() {
        return Some(px(n as f32).into());
    }
    let s = value.as_str()?.trim();
    if let Some(n) = s.strip_suffix('%') {
        return n.parse::<f32>().ok().map(|n| relative(n / 100.));
    }
    absolute(value).map(DefiniteLength::Absolute)
}

pub fn absolute(value: &Value) -> Option<AbsoluteLength> {
    if let Some(n) = value.as_f64() {
        return Some(px(n as f32).into());
    }
    let s = value.as_str()?.trim();
    if let Some(n) = s.strip_suffix("px") {
        return n.parse::<f32>().ok().map(|n| px(n).into());
    }
    if let Some(n) = s.strip_suffix("rem") {
        return n.parse::<f32>().ok().map(|n| rems(n).into());
    }
    s.parse::<f32>().ok().map(|n| px(n).into())
}

/// `#RGB`, `#RRGGBB` or `#RRGGBBAA`.
pub fn color(value: &Value) -> Option<Hsla> {
    let hex = value.as_str()?.trim().strip_prefix('#')?;
    let expanded: String = match hex.len() {
        3 | 4 => hex.chars().flat_map(|c| [c, c]).collect(),
        6 | 8 => hex.to_string(),
        _ => return None,
    };
    let n = u32::from_str_radix(&expanded, 16).ok()?;
    let rgba = if expanded.len() == 6 { (n << 8) | 0xff } else { n };
    Some(
        Rgba {
            r: ((rgba >> 24) & 0xff) as f32 / 255.,
            g: ((rgba >> 16) & 0xff) as f32 / 255.,
            b: ((rgba >> 8) & 0xff) as f32 / 255.,
            a: (rgba & 0xff) as f32 / 255.,
        }
        .into(),
    )
}

/// `{ angle: 180, stops: [["#FFFFFF00", 0], ["#FFFFFF0D", 0.12]] }`: GPUI
/// draws linear gradients with two stops.
fn gradient(value: &Value) -> Option<gpui_kit::Background> {
    let object = value.as_object()?;
    let angle = object.get("angle").and_then(Value::as_f64).unwrap_or(180.) as f32;
    let stops = object.get("stops")?.as_array()?;
    let stop = |i: usize| -> Option<gpui_kit::LinearColorStop> {
        let pair = stops.get(i)?.as_array()?;
        let color = color(pair.first()?)?;
        let at = pair.get(1).and_then(Value::as_f64).unwrap_or(i as f64) as f32;
        Some(linear_color_stop(color, at))
    };
    Some(linear_gradient(angle, stop(0)?, stop(1)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cursor_styles_override_defaults_and_legacy_flags() {
        let style = json!({"cursor": "resize-ew", "cursor_pointer": true});
        let base = StyleRefinement::default().cursor_text();
        let result = refinement(style.as_object().unwrap())(base);
        assert_eq!(result.mouse_cursor, Some(CursorStyle::ResizeLeftRight));
        assert_eq!(cursor(&json!("crosshair")), Some(CursorStyle::Crosshair));
        assert_eq!(cursor(&json!("unknown")), None);
    }

    #[test]
    fn colors_parse_with_and_without_alpha() {
        let opaque = color(&json!("#FF0000")).unwrap();
        assert_eq!(opaque.a, 1.);
        let clear = color(&json!("#FFFFFF00")).unwrap();
        assert_eq!(clear.a, 0.);
        assert!(color(&json!("red")).is_none());
    }

    #[test]
    fn lengths_accept_numbers_units_and_percentages() {
        assert_eq!(definite(&json!(12)), Some(px(12.).into()));
        assert_eq!(definite(&json!("50%")), Some(relative(0.5)));
        assert_eq!(length(&json!("auto")), Some(Length::Auto));
        assert_eq!(absolute(&json!("2rem")), Some(rems(2.).into()));
    }
}
