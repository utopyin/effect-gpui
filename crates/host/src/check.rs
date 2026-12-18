//! `effect-gpui-host check <dir>`: runs an application without a window.
//!
//! The bundle evaluates on the JS thread exactly as it would in a window, and
//! its commits build the same node table the view keeps. The check passes once
//! the application has rendered and gone quiet without failing.

use std::{
    collections::HashMap,
    fmt::Write as _,
    path::Path,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

use serde_json::Value as Json;

use crate::{
    protocol::{Commit, NodeId, Record},
    runtime::{self, JsThread, Reply},
    services::Services,
};

/// The nodes an application committed, as the view would hold them.
#[derive(Default)]
pub struct Tree {
    pub nodes: HashMap<NodeId, Record>,
    pub root: Vec<NodeId>,
}

impl Tree {
    pub fn apply(&mut self, commit: Commit) {
        if commit.reset {
            self.nodes.clear();
            self.root.clear();
        }
        for id in commit.drop {
            self.nodes.remove(&id);
        }
        for record in commit.upsert {
            self.nodes.insert(record.id, record);
        }
        if let Some(root) = commit.root {
            self.root = root;
        }
    }

    /// An indented outline: tags, ids, styles and text.
    pub fn print(&self) -> String {
        let mut out = String::new();
        for id in &self.root {
            self.print_node(*id, 0, &mut out);
        }
        out
    }

    fn print_node(&self, id: NodeId, depth: usize, out: &mut String) {
        let indent = "  ".repeat(depth);
        let Some(record) = self.nodes.get(&id) else {
            let _ = writeln!(out, "{indent}<missing {id}>");
            return;
        };
        if record.tag == "#text" {
            let _ = writeln!(out, "{indent}{:?}", record.text.clone().unwrap_or_default());
            return;
        }
        let mut line = format!("{indent}{}", record.tag);
        if let Some(name) = record.string("id") {
            let _ = write!(line, "#{name}");
        }
        if !record.events.is_empty() {
            let _ = write!(line, " on:{}", record.events.join(","));
        }
        let props: Vec<String> = record
            .props
            .iter()
            .filter(|(name, _)| name.as_str() != "id")
            .map(|(name, value)| format!("{name}={value}"))
            .collect();
        if !props.is_empty() {
            let _ = write!(line, " {}", props.join(" "));
        }
        if !record.style.is_empty() {
            let _ = write!(line, " style={}", Json::Object(record.style.clone()));
        }
        let _ = writeln!(out, "{line}");
        for child in &record.children {
            self.print_node(*child, depth + 1, out);
        }
    }

    /// Every text node, in document order.
    pub fn text(&self) -> Vec<String> {
        let mut out = Vec::new();
        for id in &self.root {
            self.collect_text(*id, &mut out);
        }
        out
    }

    fn collect_text(&self, id: NodeId, out: &mut Vec<String>) {
        let Some(record) = self.nodes.get(&id) else { return };
        if let Some(text) = &record.text {
            out.push(text.clone());
        }
        for child in &record.children {
            self.collect_text(*child, out);
        }
    }

    /// The first node, depth first, whose `accessibility_label` or `id` is `name`.
    pub fn find(&self, name: &str) -> Option<&Record> {
        self.root.iter().find_map(|id| self.find_in(*id, name))
    }

    fn find_in(&self, id: NodeId, name: &str) -> Option<&Record> {
        let record = self.nodes.get(&id)?;
        if record.string("accessibility_label") == Some(name) || record.string("id") == Some(name) {
            return Some(record);
        }
        record.children.iter().find_map(|child| self.find_in(*child, name))
    }
}

pub enum Update {
    Commit(Commit),
    Failed(Option<String>),
}

struct CheckHost {
    updates: Mutex<mpsc::Sender<Update>>,
    services: Services,
}

impl runtime::Host for CheckHost {
    fn commit(&self, commit: Commit) {
        let _ = self.updates.lock().expect("check host poisoned").send(Update::Commit(commit));
    }

    fn failed(&self, error: Option<String>) {
        let _ = self.updates.lock().expect("check host poisoned").send(Update::Failed(error));
    }

    fn call(&self, name: &str, args: Json) -> Result<Json, String> {
        self.services.call(name, args)
    }

    fn start(&self, name: &str, args: Json, reply: Reply) {
        self.services.start(name, args, reply);
    }
}

/// A running application without a window, for checks and tests.
pub struct Headless {
    pub js: JsThread,
    updates: mpsc::Receiver<Update>,
    pub tree: Tree,
    pub failure: Option<String>,
    started: bool,
}

impl Headless {
    pub fn start(source: String) -> Self {
        Self::configured(source, Default::default(), Default::default())
    }

    pub fn configured(source: String, config: crate::config::Config, dir: std::path::PathBuf) -> Self {
        let (sender, updates) = mpsc::channel();
        let host = Arc::new(CheckHost {
            updates: Mutex::new(sender),
            services: Services::new(config.window.visible, |_| {}),
        });
        Self {
            js: JsThread::configured(source, host, config.runtime, dir),
            updates,
            tree: Tree::default(),
            failure: None,
            started: false,
        }
    }

    /// Applies updates until none arrives for `quiet`, or `limit` passes.
    /// Answers whether anything arrived.
    pub fn settle(&mut self, quiet: Duration, limit: Duration) -> bool {
        self.wait(quiet, limit, false)
    }

    fn wait(&mut self, quiet: Duration, limit: Duration, wait_for_render: bool) -> bool {
        let until = Instant::now() + limit;
        let mut any = false;
        loop {
            let remaining = until.saturating_duration_since(Instant::now());
            let wait = if wait_for_render && (!self.started || self.tree.root.is_empty()) && self.failure.is_none() {
                remaining
            } else {
                quiet.min(remaining)
            };
            match self.updates.recv_timeout(wait) {
                Ok(Update::Commit(commit)) => {
                    any = true;
                    self.tree.apply(commit);
                }
                Ok(Update::Failed(failure)) => {
                    any = true;
                    self.started = failure.is_none();
                    self.failure = failure;
                }
                Err(_) => return any,
            }
            if Instant::now() >= until {
                return any;
            }
        }
    }

    /// Sends an event to the first node labelled or identified `name`.
    pub fn send(&self, name: &str, event: &str, payload: Json) -> Result<(), String> {
        let record = self.tree.find(name).ok_or_else(|| format!("no node named `{name}`"))?;
        self.js.send(runtime::Message::Event(crate::protocol::Event {
            node: record.id,
            name: event.into(),
            payload,
            rev: None,
            seq: None,
        }));
        Ok(())
    }
}

pub fn run(dir: &Path, print_tree: bool) -> Result<(), String> {
    let entry = dir.join("main.js");
    let source = std::fs::read_to_string(&entry).map_err(|error| format!("{}: {error}", entry.display()))?;
    let trace = std::env::var_os("EFFECT_GPUI_TRACE").is_some();
    let started = Instant::now();
    let config = crate::config::Config::read(dir)?;
    let mut app = Headless::configured(source, config, dir.canonicalize().map_err(|error| error.to_string())?);
    app.wait(Duration::from_millis(300), runtime::STARTUP_BUDGET + Duration::from_secs(1), true);
    if trace {
        eprintln!("[effect-gpui] settled in {:?}", started.elapsed());
    }

    let started = Instant::now();
    app.js.shutdown();
    if trace {
        eprintln!("[effect-gpui] shut down in {:?}", started.elapsed());
    }
    if let Some(failure) = app.failure {
        return Err(failure);
    }
    if !app.started {
        return Err("Application startup timed out".into());
    }
    if app.tree.root.is_empty() {
        return Err("The application rendered nothing".into());
    }
    if print_tree {
        print!("{}", app.tree.print());
    }
    eprintln!("[effect-gpui] {} renders {} nodes", dir.display(), app.tree.nodes.len());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_early_render_does_not_mask_a_startup_failure() {
        let mut app = Headless::start(
            r##"
                __runtime.app = {
                    async start() {
                        __runtime.commit(JSON.stringify({ reset: true, root: [1],
                            upsert: [{ id: 1, tag: "#text", text: "loading" }] }));
                        await new Promise(resolve => setTimeout(resolve, 30));
                        throw new Error("props failed");
                    },
                    dispose() { this.disposed = true; }
                };
            "##.into(),
        );
        app.wait(Duration::from_millis(2), Duration::from_secs(3), true);
        app.js.shutdown();
        assert_eq!(app.tree.text(), ["loading"]);
        assert!(app.failure.is_some_and(|error| error.contains("props failed")));
    }
}
