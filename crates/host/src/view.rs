//! The UI thread's side: node records in, GPUI elements out.
//!
//! [`EffectView`] keeps the records the JS thread commits, and its `render`
//! builds a fresh element tree from them. It never calls JavaScript: native
//! handlers only send an [`Event`] to the JS thread, which answers with the
//! next commit.

use std::{
    cell::RefCell,
    collections::HashMap,
    rc::Rc,
    sync::{Arc, mpsc::Sender},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use gpui_kit::{
    AnyElement, App, AppContext as _, Bounds, ClickEvent, Context, ElementId, Entity, FocusHandle, InteractiveElement,
    IntoElement, KeyDownEvent, KeyUpEvent, Keystroke, Modifiers, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, ParentElement, Pixels, Render, SharedString, StatefulInteractiveElement,
    Styled, Subscription, Window, WindowControlArea, canvas, div, img, svg,
    base::{
        Button, Checkbox, CheckboxState, Link, Radio, Switch, Toggle,
        input::{Input, InputEditorStyle, InputEvent, InputState},
    },
    component::tooltip::Tooltip,
};
use serde_json::{Map, Value, json};

use crate::{
    gate::{self, Gate},
    protocol::{Commit, Event, NodeId, Record, Request},
    registry::{Custom, Emitter, Registry},
    runtime::Message,
    style,
};

// Resolve the caret inside the styled container, where GPUI has applied
// inherited text colors. The native input owns blinking, editing and IME.
#[derive(IntoElement)]
struct TextField {
    state: Entity<InputState>,
    caret: Option<gpui_kit::Hsla>,
}

impl gpui_kit::RenderOnce for TextField {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let caret = self.caret.unwrap_or_else(|| window.text_style().color);
        self.state.update(cx, |state, _| {
            state.set_editor_style(InputEditorStyle { caret, ..Default::default() });
        });
        Input::new(&self.state)
    }
}

/// One window's Effect UI tree.
pub struct EffectView {
    nodes: HashMap<NodeId, Record>,
    root: Vec<NodeId>,
    failure: Option<String>,
    events: Sender<Message>,
    registry: Rc<Registry>,
    inputs: HashMap<NodeId, Controlled>,
    inline_images: HashMap<NodeId, Arc<gpui_kit::Image>>,
    focus: HashMap<NodeId, FocusHandle>,
    /// Laid-out bounds of nodes with pointer handlers, for `local_position`.
    bounds: Rc<RefCell<HashMap<NodeId, Bounds<Pixels>>>>,
    /// Holds keystrokes while the app answers a key press or click.
    pub gate: Gate,
}

/// A native text input whose value the Model controls.
///
/// The input applies an edit at once and sends `change` with a new revision.
/// A commit carries the value the Model wants and the revision it answers; a
/// value answering an older revision is stale, because a newer `change` is on
/// its way, and is ignored.
struct Controlled {
    state: Entity<InputState>,
    rev: u64,
    placeholder: Option<String>,
    _subscription: Subscription,
}

impl EffectView {
    pub fn new(events: Sender<Message>, registry: Rc<Registry>) -> Self {
        Self {
            nodes: HashMap::new(),
            root: Vec::new(),
            failure: None,
            events,
            registry,
            inputs: HashMap::new(),
            inline_images: HashMap::new(),
            focus: HashMap::new(),
            bounds: Rc::default(),
            gate: Gate::default(),
        }
    }

    /// The JS thread for a new runtime after a reload.
    pub fn set_events(&mut self, events: Sender<Message>) {
        self.events = events;
    }

    pub fn fail(&mut self, failure: Option<String>, cx: &mut Context<Self>) {
        self.failure = failure;
        cx.notify();
    }

    pub fn apply(&mut self, commit: Commit, window: &mut Window, cx: &mut Context<Self>) {
        if commit.reset {
            self.nodes.clear();
            self.root.clear();
            self.inputs.clear();
            self.inline_images.clear();
            self.focus.clear();
            self.bounds.borrow_mut().clear();
        }

        for id in &commit.drop {
            self.nodes.remove(id);
            self.inputs.remove(id);
            self.inline_images.remove(id);
            self.focus.remove(id);
            self.bounds.borrow_mut().remove(id);
        }

        let mut inputs = Vec::new();
        for record in commit.upsert {
            if record.tag == "input" {
                inputs.push(record.id);
            }
            // Decode inline PNGs when the source changes, not on every frame.
            if record.tag == "img" {
                let src = record.string("src");
                if src != self.nodes.get(&record.id).and_then(|old| old.string("src")) {
                    self.inline_images.remove(&record.id);
                    if let Some(data) = src.and_then(|s| s.strip_prefix("data:image/png;base64,"))
                        && let Ok(bytes) = STANDARD.decode(data)
                    {
                        let image = gpui_kit::Image::from_bytes(gpui_kit::ImageFormat::Png, bytes);
                        self.inline_images.insert(record.id, Arc::new(image));
                    }
                }
            }
            self.nodes.insert(record.id, record);
        }

        if let Some(root) = commit.root {
            self.root = root;
        }

        for id in inputs {
            self.sync_input(id, window, cx);
        }

        for request in commit.requests {
            self.request(request, window, cx);
        }

        cx.notify();
    }

    fn request(&mut self, request: Request, window: &mut Window, cx: &mut Context<Self>) {
        match request {
            Request::Focus { node } => {
                if let Some(input) = self.inputs.get(&node) {
                    input.state.update(cx, |state, cx| state.focus(window, cx));
                } else if self.nodes.contains_key(&node) {
                    let handle = self.focus_handle(node, cx);
                    window.focus(&handle, cx);
                }
            }
            Request::FocusNext => window.focus_next(cx),
            Request::FocusPrevious => window.focus_prev(cx),
        }
    }

    fn focus_handle(&mut self, node: NodeId, cx: &mut Context<Self>) -> FocusHandle {
        self.focus
            .entry(node)
            .or_insert_with(|| cx.focus_handle())
            .clone()
    }

    fn sync_input(&mut self, id: NodeId, window: &mut Window, cx: &mut Context<Self>) {
        let Some(record) = self.nodes.get(&id) else { return };
        let value = record.string("value").unwrap_or_default().to_string();
        let placeholder = record.string("placeholder").map(str::to_string);
        let answered = record.rev.unwrap_or(0);

        if !self.inputs.contains_key(&id) {
            let state = cx.new(|cx| InputState::new(window, cx));
            let events = self.events.clone();
            let subscription = cx.subscribe_in(&state, window, move |this: &mut Self, state, event: &InputEvent, _, cx| {
                let send = |name: &str, payload: Value, rev: Option<u64>| {
                    let _ = this.events.send(Message::Event(Event {
                        node: id,
                        name: name.into(),
                        payload,
                        rev,
                        seq: None,
                    }));
                };
                match event {
                    InputEvent::Change => {
                        let Some(input) = this.inputs.get_mut(&id) else { return };
                        input.rev += 1;
                        let rev = input.rev;
                        let value = state.read(cx).value().to_string();
                        send("change", Value::String(value), Some(rev));
                    }
                    InputEvent::PressEnter { .. } => send("submit", Value::Null, None),
                    InputEvent::Focus => send("focus", Value::Null, None),
                    InputEvent::Blur => send("blur", Value::Null, None),
                }
                let _ = &events;
            });
            state.update(cx, |state, cx| state.set_value(value.clone(), window, cx));
            self.inputs.insert(
                id,
                Controlled {
                    state,
                    rev: 0,
                    placeholder: None,
                    _subscription: subscription,
                },
            );
        }

        let input = self.inputs.get_mut(&id).expect("inserted above");
        if input.placeholder != placeholder {
            let text = placeholder.clone().unwrap_or_default();
            input.state.update(cx, |state, cx| state.set_placeholder(text, window, cx));
            input.placeholder = placeholder;
        }
        if answered >= input.rev && input.state.read(cx).value().as_ref() != value {
            input.state.update(cx, |state, cx| state.set_value(value, window, cx));
        }
    }

    fn build(&mut self, id: NodeId, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(record) = self.nodes.get(&id).cloned() else {
            return div().into_any_element();
        };

        if record.tag == "#text" {
            return SharedString::from(record.text.clone().unwrap_or_default()).into_any_element();
        }

        let children: Vec<AnyElement> = record
            .children
            .iter()
            .map(|child| self.build(*child, window, cx))
            .collect();

        let element_id: ElementId = match record.string("id") {
            Some(name) => ElementId::Name(name.to_string().into()),
            None => ElementId::Integer(id),
        };
        let wiring = Wiring {
            node: id,
            events: self.events.clone(),
            bounds: self.bounds.clone(),
            gate: self.gate.clone(),
        };
        let focus = if record.listens("key_down") || record.listens("key_up") || record.prop("tab_stop").is_some() {
            let handle = self.focus_handle(id, cx);
            let tab_stop = record.prop("tab_stop").and_then(Value::as_bool);
            Some(match tab_stop {
                Some(tab_stop) => handle.tab_stop(tab_stop),
                None => handle,
            })
        } else {
            None
        };

        match record.tag.as_str() {
            "div" => wiring.finish(div().id(element_id), &record, focus.as_ref(), children, window),
            "row" => wiring.finish(
                div().id(element_id).flex().flex_row().items_center(),
                &record,
                focus.as_ref(),
                children,
                window,
            ),
            "column" => wiring.finish(div().id(element_id).flex().flex_col(), &record, focus.as_ref(), children, window),
            "button" => {
                let mut button = Button::new(element_id)
                    .disabled(record.flag("disabled"))
                    .selected(record.flag("selected"));
                if let Some(label) = record.string("accessibility_label") {
                    button = button.accessibility_label(label.to_string());
                }
                if let Some(tab_stop) = record.prop("tab_stop").and_then(Value::as_bool) {
                    button = button.tab_stop(tab_stop);
                }
                if record.listens("click") {
                    let wiring = wiring.clone();
                    // Effect UI delivers an event to the innermost handler only.
                    button = button.on_click(move |event, window, cx| {
                        cx.stop_propagation();
                        wiring.emit_held("click", click(event), window, cx)
                    });
                }
                wiring.finish_with(button, &record, None, children, window, &["click"])
            }
            "link" => {
                let mut link = Link::new(element_id).disabled(record.flag("disabled"));
                if let Some(href) = record.string("href") {
                    link = link.href(href.to_string());
                }
                if let Some(label) = record.string("accessibility_label") {
                    link = link.accessibility_label(label.to_string());
                }
                if record.listens("click") {
                    let wiring = wiring.clone();
                    link = link.on_activate(move |event, window, cx| {
                        cx.stop_propagation();
                        wiring.emit_held("click", click(event), window, cx)
                    });
                }
                wiring.finish_with(link, &record, None, children, window, &["click"])
            }
            "checkbox" => {
                let mut control = Checkbox::new(element_id)
                    .checked(record.flag("checked"))
                    .disabled(record.flag("disabled"));
                if record.listens("change") {
                    let wiring = wiring.clone();
                    control = control.on_change(move |state, _, _, cx| {
                        cx.stop_propagation();
                        wiring.emit("change", Value::Bool(state == CheckboxState::Checked))
                    });
                }
                wiring.finish_with(control, &record, None, children, window, &[])
            }
            "switch" => {
                let mut control = Switch::new(element_id)
                    .checked(record.flag("checked"))
                    .disabled(record.flag("disabled"));
                if record.listens("change") {
                    let wiring = wiring.clone();
                    control = control.on_change(move |checked, _, _, cx| {
                        cx.stop_propagation();
                        wiring.emit("change", Value::Bool(checked))
                    });
                }
                wiring.finish_with(control, &record, None, children, window, &[])
            }
            "radio" => {
                let mut control = Radio::new(element_id)
                    .checked(record.flag("checked"))
                    .disabled(record.flag("disabled"));
                if record.listens("change") {
                    let wiring = wiring.clone();
                    control = control.on_change(move |checked, _, _, cx| {
                        cx.stop_propagation();
                        wiring.emit("change", Value::Bool(checked))
                    });
                }
                wiring.finish_with(control, &record, None, children, window, &[])
            }
            "toggle" => {
                let mut control = Toggle::new(element_id)
                    .pressed(record.flag("checked"))
                    .disabled(record.flag("disabled"));
                if record.listens("change") {
                    let wiring = wiring.clone();
                    control = control.on_change(move |pressed, _, _, cx| {
                        cx.stop_propagation();
                        wiring.emit("change", Value::Bool(pressed))
                    });
                }
                wiring.finish_with(control, &record, None, children, window, &[])
            }
            "input" => {
                let Some(input) = self.inputs.get(&id) else {
                    return div().into_any_element();
                };
                let container = div().id(element_id).cursor_text().child(TextField {
                    state: input.state.clone(),
                    caret: record.prop("caret_color").and_then(style::color),
                });
                wiring.finish_with(container, &record, None, Vec::new(), window, &["change", "submit", "focus", "blur"])
            }
            "svg" => {
                let path = record.string("path").unwrap_or_default().to_string();
                style::apply(svg().path(path), &record.style).into_any_element()
            }
            "img" => {
                let source = record.string("src").unwrap_or_default();
                let image = match self.inline_images.get(&id) {
                    Some(image) => img(image.clone()),
                    None if source.starts_with("data:image/png;base64,") => {
                        return style::apply(div(), &record.style).into_any_element();
                    }
                    None => img(source),
                };
                style::apply(image, &record.style).into_any_element()
            }
            tag => match self.registry.get(tag) {
                Some(factory) => factory(
                    Custom {
                        record: &record,
                        id: element_id,
                        children,
                        emit: Emitter::new(id, self.events.clone()),
                    },
                    window,
                    cx,
                ),
                None => unknown(tag),
            },
        }
    }
}

impl Render for EffectView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(failure) = &self.failure {
            return failure_card(failure).into_any_element();
        }

        let root = self.root.clone();
        let mut children: Vec<AnyElement> = root.iter().map(|id| self.build(*id, window, cx)).collect();
        if children.len() == 1 {
            let child = children.pop().expect("one child");
            return div().size_full().child(child).into_any_element();
        }
        div().size_full().children(children).into_any_element()
    }
}

fn unknown(tag: &str) -> AnyElement {
    div()
        .p_1()
        .bg(gpui_kit::rgb(0x5a1d1d))
        .text_color(gpui_kit::rgb(0xffd7d7))
        .child(format!("Unknown element `{tag}`. Register it in the host."))
        .into_any_element()
}

fn failure_card(message: &str) -> impl IntoElement {
    div()
        .id("effect-gpui-failure")
        .size_full()
        .p_6()
        .flex()
        .flex_col()
        .gap_3()
        .bg(gpui_kit::rgb(0x1c1416))
        .text_color(gpui_kit::rgb(0xf4d6d6))
        .overflow_y_scroll()
        .child(div().text_lg().font_weight(gpui_kit::FontWeight::SEMIBOLD).child("The application stopped"))
        .child(div().text_sm().font_family("Menlo").whitespace_normal().child(message.to_string()))
}

/// Everything a native handler needs to report an event.
#[derive(Clone)]
struct Wiring {
    node: NodeId,
    events: Sender<Message>,
    bounds: Rc<RefCell<HashMap<NodeId, Bounds<Pixels>>>>,
    gate: Gate,
}

impl Wiring {
    fn emit(&self, name: &str, payload: Value) {
        self.send(name, payload, None);
    }

    /// Sends a key press or click, and holds the keys typed after it until
    /// the app has answered, so they reach whatever the answer focuses.
    fn emit_held(&self, name: &str, payload: Value, window: &mut Window, cx: &mut App) {
        let seq = self.gate.borrow_mut().hold();
        self.send(name, payload, Some(seq));
        gate::release_later(&self.gate, window, cx);
    }

    fn send(&self, name: &str, payload: Value, seq: Option<u64>) {
        let _ = self.events.send(Message::Event(Event {
            node: self.node,
            name: name.into(),
            payload,
            rev: None,
            seq,
        }));
    }

    fn finish<E>(&self, element: E, record: &Record, focus: Option<&FocusHandle>, children: Vec<AnyElement>, window: &mut Window) -> AnyElement
    where
        E: StatefulInteractiveElement + Styled + ParentElement + IntoElement + 'static,
    {
        let mut element = element;
        if record.listens("click") {
            let wiring = self.clone();
            element = element.on_click(move |event, window, cx| {
                cx.stop_propagation();
                wiring.emit_held("click", click(event), window, cx);
            });
        }
        self.finish_with(element, record, focus, children, window, &[])
    }

    /// Wires the handlers every element shares. `own` lists the events the
    /// element already handled itself.
    fn finish_with<E>(
        &self,
        element: E,
        record: &Record,
        focus: Option<&FocusHandle>,
        children: Vec<AnyElement>,
        _window: &mut Window,
        _own: &[&str],
    ) -> AnyElement
    where
        E: StatefulInteractiveElement + Styled + ParentElement + IntoElement + 'static,
    {
        let element = match record.tag.as_str() {
            "button" | "link" | "checkbox" | "switch" | "radio" | "toggle" if !record.flag("disabled") => element.cursor_pointer(),
            _ => element,
        };
        let mut element = style::apply(element, &record.style);

        if let Some(Value::Object(hover)) = record.prop("hover_style") {
            element = element.hover(style::refinement(hover));
        }
        if let Some(Value::Object(active)) = record.prop("active_style") {
            element = element.active(style::refinement(active));
        }
        if let Some(focus) = focus {
            element = element.track_focus(focus);
        }
        if let Some(Value::Object(focused)) = record.prop("focus_style") {
            element = element.focus(style::refinement(focused));
        }
        if let Some(text) = record.string("tooltip") {
            let text = SharedString::from(text.to_string());
            element = element.tooltip(move |window, cx| Tooltip::new(text.clone()).build(window, cx));
        }
        if record.string("window_control_area") == Some("drag") {
            element = element.window_control_area(WindowControlArea::Drag);
        }

        let pointer = record.listens("mouse_down") || record.listens("mouse_up") || record.listens("mouse_move");
        if record.listens("mouse_down") {
            let wiring = self.clone();
            element = element.on_mouse_down(MouseButton::Left, move |event: &MouseDownEvent, window, cx| {
                cx.stop_propagation();
                let mut payload = wiring.pointer(event.position, &event.modifiers);
                payload.insert("button".into(), json!("left"));
                payload.insert("click_count".into(), json!(event.click_count));
                wiring.emit_held("mouse_down", Value::Object(payload), window, cx);
            });
        }
        if record.listens("mouse_up") {
            let wiring = self.clone();
            element = element.on_mouse_up(MouseButton::Left, move |event: &MouseUpEvent, window, cx| {
                cx.stop_propagation();
                let mut payload = wiring.pointer(event.position, &event.modifiers);
                payload.insert("button".into(), json!("left"));
                payload.insert("click_count".into(), json!(event.click_count));
                wiring.emit_held("mouse_up", Value::Object(payload), window, cx);
            });
        }
        if record.listens("mouse_move") {
            let wiring = self.clone();
            element = element.on_mouse_move(move |event: &MouseMoveEvent, window, cx| {
                // Only moves over this element, as the shell delivered them.
                let inside = wiring
                    .bounds
                    .borrow()
                    .get(&wiring.node)
                    .is_none_or(|bounds| bounds.contains(&event.position));
                if !inside {
                    return;
                }
                cx.stop_propagation();
                let _ = window;
                let payload = wiring.pointer(event.position, &event.modifiers);
                wiring.emit("mouse_move", Value::Object(payload));
            });
        }
        if record.listens("hover") {
            let wiring = self.clone();
            element = element.on_hover(move |hovered, _, _| wiring.emit("hover", Value::Bool(*hovered)));
        }
        if record.listens("key_down") {
            let wiring = self.clone();
            let filter = KeyFilter::from(record.prop("key_filter"));
            let own = focus.cloned();
            element = element.on_key_down(move |event: &KeyDownEvent, window, cx| {
                let focused = own.as_ref().is_some_and(|handle| handle.is_focused(window));
                if !filter.takes(&event.keystroke, event.is_held, focused) {
                    return;
                }
                cx.stop_propagation();
                wiring.emit_held("key_down", key(&event.keystroke, event.is_held), window, cx);
            });
        }
        if record.listens("key_up") {
            let wiring = self.clone();
            let filter = KeyFilter::from(record.prop("key_filter"));
            let own = focus.cloned();
            element = element.on_key_up(move |event: &KeyUpEvent, window, cx| {
                let focused = own.as_ref().is_some_and(|handle| handle.is_focused(window));
                if !filter.takes(&event.keystroke, false, focused) {
                    return;
                }
                cx.stop_propagation();
                wiring.emit("key_up", key(&event.keystroke, false));
            });
        }

        if pointer {
            let node = self.node;
            let bounds = self.bounds.clone();
            element = element.child(
                canvas(
                    move |area, _, _| {
                        bounds.borrow_mut().insert(node, area);
                    },
                    |_, _, _, _| {},
                )
                .absolute()
                .size_full(),
            );
        }

        element.children(children).into_any_element()
    }

    fn pointer(&self, position: gpui_kit::Point<Pixels>, modifiers: &Modifiers) -> Map<String, Value> {
        let mut payload = Map::new();
        payload.insert("position".into(), point(position.x, position.y));
        payload.insert("modifiers".into(), modifiers_json(modifiers));
        if let Some(bounds) = self.bounds.borrow().get(&self.node) {
            payload.insert(
                "local_position".into(),
                point(position.x - bounds.origin.x, position.y - bounds.origin.y),
            );
            payload.insert(
                "bounds".into(),
                json!({
                    "x": f32::from(bounds.origin.x),
                    "y": f32::from(bounds.origin.y),
                    "width": f32::from(bounds.size.width),
                    "height": f32::from(bounds.size.height),
                }),
            );
        }
        payload
    }
}

/// Which keystrokes a `key_down` handler takes. The rest propagate, so a
/// focused native input keeps typing, composition and editing shortcuts.
#[derive(Default)]
struct KeyFilter {
    /// Keystrokes or keys to take. `None` takes every keystroke.
    keys: Option<Vec<String>>,
    /// Keys to take only while this element itself has the keyboard, not a
    /// descendant such as a tab-focused button.
    own: Vec<String>,
    /// Keystrokes still taken while the key repeats. `None` takes every one.
    held: Option<Vec<String>>,
}

impl From<Option<&Value>> for KeyFilter {
    fn from(value: Option<&Value>) -> Self {
        let list = |name: &str| -> Option<Vec<String>> {
            value?.get(name)?.as_array().map(|items| {
                items.iter().filter_map(Value::as_str).map(str::to_string).collect()
            })
        };
        Self {
            keys: list("keys"),
            own: list("own").unwrap_or_default(),
            held: list("held"),
        }
    }
}

impl KeyFilter {
    fn takes(&self, keystroke: &Keystroke, held: bool, focused: bool) -> bool {
        let stroke = unparse(keystroke);
        let matches = |list: &[String]| list.iter().any(|k| *k == stroke || *k == keystroke.key);
        if let Some(keys) = &self.keys {
            if !matches(keys) {
                return false;
            }
        }
        if matches(&self.own) && !focused {
            return false;
        }
        if held {
            if let Some(allowed) = &self.held {
                return matches(allowed);
            }
        }
        true
    }
}

fn unparse(keystroke: &Keystroke) -> String {
    let m = &keystroke.modifiers;
    let mut out = String::new();
    if m.control {
        out.push_str("ctrl-");
    }
    if m.alt {
        out.push_str("alt-");
    }
    if m.shift {
        out.push_str("shift-");
    }
    if m.platform {
        out.push_str("cmd-");
    }
    if m.function {
        out.push_str("fn-");
    }
    out.push_str(&keystroke.key);
    out
}

fn key(keystroke: &Keystroke, held: bool) -> Value {
    json!({
        "key": keystroke.key,
        "keystroke": unparse(keystroke),
        "key_char": keystroke.key_char,
        "modifiers": modifiers_json(&keystroke.modifiers),
        "is_held": held,
    })
}

fn click(event: &ClickEvent) -> Value {
    json!({
        "click_count": event.click_count(),
        "modifiers": modifiers_json(&event.modifiers()),
    })
}

fn point(x: Pixels, y: Pixels) -> Value {
    json!({ "x": f32::from(x), "y": f32::from(y) })
}

fn modifiers_json(modifiers: &Modifiers) -> Value {
    json!({
        "shift": modifiers.shift,
        "control": modifiers.control,
        "alt": modifiers.alt,
        "platform": modifiers.platform,
        "function": modifiers.function,
    })
}
