//! Native elements an application adds to the vocabulary.
//!
//! The built-in tags cover layout, text and the gpui-base controls. Anything
//! else is a Rust function registered under a tag name, which a view reaches
//! with `h.el("name")`. Build your own host binary to add one:
//!
//! ```no_run
//! use effect_gpui::{Host, gpui_kit::{div, IntoElement, ParentElement, Styled}};
//!
//! fn main() {
//!     Host::new()
//!         .element("badge", |custom, _, _| {
//!             let label = custom.record.string("label").unwrap_or_default().to_string();
//!             custom.style(div().px_2().rounded_md()).child(label).into_any_element()
//!         })
//!         .main();
//! }
//! ```

use std::{collections::HashMap, rc::Rc, sync::mpsc::Sender};

use gpui_kit::{AnyElement, App, ElementId, Styled, Window};
use serde_json::Value;

use crate::{
    protocol::{Event, NodeId, Record},
    runtime::Message,
    style,
};

/// What a registered element builds from.
pub struct Custom<'a> {
    /// The node's props, attributes, style and handler names.
    pub record: &'a Record,
    /// A stable id for stateful GPUI elements.
    pub id: ElementId,
    /// The node's children, already built.
    pub children: Vec<AnyElement>,
    /// Sends events to the node's handlers.
    pub emit: Emitter,
}

impl Custom<'_> {
    /// Applies the node's `.style(...)` to an element.
    pub fn style<S: Styled>(&self, element: S) -> S {
        style::apply(element, &self.record.style)
    }
}

/// Sends an event to one node's handler on the JS thread.
#[derive(Clone)]
pub struct Emitter {
    node: NodeId,
    events: Sender<Message>,
}

impl Emitter {
    pub(crate) fn new(node: NodeId, events: Sender<Message>) -> Self {
        Self { node, events }
    }

    pub fn emit(&self, name: &str, payload: Value) {
        let _ = self.events.send(Message::Event(Event {
            node: self.node,
            name: name.into(),
            payload,
            rev: None,
            seq: None,
        }));
    }
}

pub type Factory = Rc<dyn Fn(Custom<'_>, &mut Window, &mut App) -> AnyElement>;

#[derive(Default, Clone)]
pub struct Registry {
    factories: HashMap<String, Factory>,
}

impl Registry {
    pub fn insert(
        &mut self,
        tag: impl Into<String>,
        factory: impl Fn(Custom<'_>, &mut Window, &mut App) -> AnyElement + 'static,
    ) {
        self.factories.insert(tag.into(), Rc::new(factory));
    }

    pub fn get(&self, tag: &str) -> Option<Factory> {
        self.factories.get(tag).cloned()
    }
}
