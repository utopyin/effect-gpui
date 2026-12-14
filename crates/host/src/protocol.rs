//! What crosses between the JS thread and the UI thread.
//!
//! The adapter in `src/GpuiHost.ts` keeps the node tree. At the end of every
//! Effect UI flush it sends one [`Commit`] holding the full record of each node
//! the flush touched. Applying a record replaces the node, so a commit is
//! idempotent and never half applied. Events go back as [`Event`]s that name
//! the node and the handler.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Unique across hot reloads: each runtime numbers from `session << 32`.
pub type NodeId = u64;

/// One Effect UI flush, sent by the adapter as JSON.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Commit {
    /// The first commit of a runtime: forget every node from before, which a
    /// hot reload left behind.
    pub reset: bool,
    /// The root's children, when they changed.
    pub root: Option<Vec<NodeId>>,
    /// New or changed nodes, as full records.
    pub upsert: Vec<Record>,
    /// Nodes that left the tree.
    pub drop: Vec<NodeId>,
    /// One-shot instructions, applied after the records.
    pub requests: Vec<Request>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Record {
    pub id: NodeId,
    /// `#text` for text, else the element's tag.
    pub tag: String,
    pub text: Option<String>,
    /// `.style(...)`: GPUI style methods by name.
    pub style: Map<String, Value>,
    /// Every other property and attribute, by name.
    pub props: Map<String, Value>,
    /// The names of the handlers the element has.
    pub events: Vec<String>,
    pub children: Vec<NodeId>,
    /// The input revision a controlled value answers. See `view::Controlled`.
    pub rev: Option<u64>,
}

impl Record {
    pub fn prop(&self, name: &str) -> Option<&Value> {
        self.props.get(name).filter(|value| !value.is_null())
    }

    pub fn string(&self, name: &str) -> Option<&str> {
        self.prop(name).and_then(Value::as_str)
    }

    pub fn flag(&self, name: &str) -> bool {
        self.prop(name).and_then(Value::as_bool).unwrap_or(false)
    }

    pub fn number(&self, name: &str) -> Option<f64> {
        self.prop(name).and_then(Value::as_f64)
    }

    pub fn listens(&self, event: &str) -> bool {
        self.events.iter().any(|name| name == event)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Request {
    /// Give the keyboard to a node.
    Focus { node: NodeId },
    /// Move the keyboard to the next or previous tab stop.
    FocusNext,
    FocusPrevious,
}

/// A native event for one node's handler.
#[derive(Debug, Clone, Serialize)]
pub struct Event {
    pub node: NodeId,
    pub name: String,
    pub payload: Value,
    /// For controlled inputs: the revision this edit produced.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rev: Option<u64>,
    /// Set when the window holds keystrokes until the app answers this event.
    #[serde(skip)]
    pub seq: Option<u64>,
}
